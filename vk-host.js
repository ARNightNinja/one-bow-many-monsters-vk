// Playgama initializes VK Bridge. Bind only the VK build to the existing KLG callbacks.
function bindArcherVK(bridge, host, notify) {
    const query = new URLSearchParams(location.search);
    const app = query.get('vk_app_id') || query.get('api_id');
    if (!app && bridge.platform.id !== 'vk') {
        bridge.platform.on('pause_state_changed', value => notify('OnPauseStateChanged', String(value)));
        return;
    }
    if (app !== '54959109' || bridge.platform.id !== 'vk' || !window.vkBridge)
        throw Error('Wrong VK host or application');

    const sdk = window.vkBridge;
    window.archerVK = true;
    const locale = (query.get('vk_language') || (query.get('language') === '3' ? 'en' : 'ru'))
        .toLowerCase().split(/[-_]/)[0];
    window.getPlatformLanguage = () => ['en','fr','de','pt','es','it','zh','ja','ko'].includes(locale) ? locale : 'ru';
    console.info('[Archer] VK Bridge initialized', window.getPlatformLanguage());

    let hidden = false, paused = bridge.platform.isPaused, sharing = false;
    let previous;
    function syncPause() {
        const next = Boolean(document.hidden || hidden || paused || sharing);
        if (previous !== next) notify('OnPauseStateChanged', String(next));
        previous = next;
    }
    sdk.subscribe(({detail}) => {
        if (detail.type === 'VKWebAppViewHide') hidden = true;
        else if (detail.type === 'VKWebAppViewRestore') hidden = false;
        else return;
        syncPause();
    });
    document.addEventListener('visibilitychange', syncPause);
    bridge.platform.on('pause_state_changed', value => { paused = value; syncPause(); });
    syncPause();

    window.archerShare = async () => {
        if (sharing || hidden || paused || document.hidden) return;
        sharing = true;
        syncPause();
        try {
            await klgBounded(sdk.send('VKWebAppShare', {link:'https://vk.ru/app54959109'}), 'Share', 60000);
        } catch { /* Closing the native dialog is a normal outcome. */ }
        finally { sharing = false; syncPause(); }
    };

    const transfer = archerStorage(sdk);
    let saved = false;
    host.storage = async (id, action, key, value) => {
        let result;
        try {
            const data = await klgBounded(transfer(action, key, value), 'VK storage', action === 'read' ? 4500 : 15000);
            result = {id, success:true, present:data != null, value:data};
            if (action === 'read') console.info('[Archer] VK read', key, result.present);
            else if (!saved) { saved = true; console.info('[Archer] VK write confirmed'); }
        } catch {
            result = {id, success:false, error:'VK storage ' + action + ' failed'};
        }
        window.unityInstance.SendMessage('KlgPlaygamaReceiver', 'OnStorageResult', JSON.stringify(result));
    };

    // Direct native requests bypass Playgama's timer. Keep the first minute ad-free.
    let nextInterstitial = performance.now() + 60000;
    async function ad(reward) {
        const event = reward ? 'OnRewardedStateChanged' : 'OnInterstitialStateChanged';
        const params = reward ? {ad_format:'reward', use_waterfall:true} : {ad_format:'interstitial'};
        if (previous || (!reward && performance.now() < nextInterstitial)) return notify(event, 'failed');
        try {
            const check = await klgBounded(sdk.send('VKWebAppCheckNativeAds', params), 'VK check', 3500);
            if (check.result !== true || previous) return notify(event, 'failed');
            notify(event, 'opened');
            const response = await klgBounded(sdk.send('VKWebAppShowNativeAds', params), 'VK ad', 180000);
            if (!reward) nextInterstitial = performance.now() + 60000;
            if (response.result !== true) return notify(event, 'failed');
            if (reward) notify(event, 'rewarded');
            notify(event, 'closed');
        } catch { notify(event, 'failed'); }
    }
    window.showInterstitial = () => ad(false);
    window.showRewarded = () => ad(true);
}

// Unity serializes writes. Store small saves directly, and stage larger saves in the
// inactive slot before switching the header. Check each generation before decoding.
function archerStorage(sdk) {
    const head = 'Archer_v1';
    const keys = ['game_save', 'Archer.Language'];
    let snapshot, slot = 0, writing = false;
    const partKeys = (bank, count) => Array.from({length:count}, (_, i) => head + '_' + bank + '_' + i);
    async function get(names) {
        const response = await sdk.send('VKWebAppStorageGet', {keys:names});
        return names.map(key => {
            const row = response.keys.find(item => item.key === key);
            if (typeof row?.value !== 'string') throw Error('Incomplete VK read');
            return row.value;
        });
    }
    async function set(key, value) {
        const result = await sdk.send('VKWebAppStorageSet', {key, value});
        if (result.result !== true) throw Error('Unconfirmed VK write');
    }
    async function digest(text) {
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return btoa(String.fromCharCode(...new Uint8Array(hash)));
    }
    async function load() {
        let header;
        try { [header] = await get([head]); }
        catch {
            // Some VK clients reject the first request while opening the frame.
            await new Promise(resolve => setTimeout(resolve, 350));
            [header] = await get([head]);
        }
        if (!header) return {};
        let data = JSON.parse(header);
        if (data?.parts !== undefined) {
            if (![0,1].includes(data.slot) || !Number.isInteger(data.parts) || data.parts < 1 || data.parts > 32)
                throw Error('Invalid VK save header');
            slot = data.slot;
            const encoded = (await get(partKeys(slot, data.parts))).join('');
            if (await digest(encoded) !== data.hash) throw Error('Incomplete VK save');
            data = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0))));
        }
        if (!data || Array.isArray(data) || typeof data !== 'object' ||
            Object.keys(data).some(key => !keys.includes(key) || typeof data[key] !== 'string'))
            throw Error('Invalid VK save');
        return data;
    }
    async function store(data) {
        const text = JSON.stringify(data);
        const bytes = new TextEncoder().encode(text);
        if (bytes.length <= 4000) return set(head, text);
        // Encode each 3000-byte part separately to stay below VK's value size limit.
        const parts = Math.ceil(bytes.length / 3000);
        if (parts > 32) throw Error('Oversized VK save');
        const bank = 1 - slot;
        const names = partKeys(bank, parts);
        let payload = '';
        for (let i = 0; i < parts; i++) {
            const part = btoa(String.fromCharCode(...bytes.subarray(i * 3000, (i + 1) * 3000)));
            await set(names[i], part);
            payload += part;
        }
        await set(head, JSON.stringify({slot:bank, parts, hash:await digest(payload)}));
        slot = bank;
    }
    return async (action, key, value) => {
        if (!keys.includes(key)) throw Error('Unexpected game key');
        if (action === 'read') {
            if (!snapshot) snapshot = await load();
            return snapshot[key] ?? null;
        }
        // A Unity timeout cannot cancel an outstanding VK write. Never let a retry
        // race that write or reuse its staging slot.
        if (!snapshot || writing) throw Error('No safe VK snapshot');
        const next = {...snapshot};
        if (action === 'delete') delete next[key];
        else if (action === 'write' && typeof value === 'string') next[key] = value;
        else throw Error('Invalid VK mutation');
        writing = true;
        try {
            await store(next);
            snapshot = next;
        } finally { writing = false; }
    };
}
