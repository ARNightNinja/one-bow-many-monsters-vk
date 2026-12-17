if (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)) {
    let meta = document.createElement('meta')
    meta.name = 'viewport'
    meta.content = 'width=device-width, height=device-height, initial-scale=1.0, user-scalable=no, shrink-to-fit=yes'
    document.getElementsByTagName('head')[0].appendChild(meta)
}

const CANVAS = document.getElementById('canvas')
const STORAGE_DATA_SEPARATOR = '{bridge_data_separator}'
const STORAGE_KEYS_SEPARATOR = '{bridge_keys_separator}'
const STORAGE_VALUES_SEPARATOR = '{bridge_values_separator}'

// utils
window.unityInstance = null
const messageQueue = []
let progressBarFillingInterval = null
let progressBarCompleteFillingStarted = false

function sendMessageToUnity(name, value) {
    if (window.unityInstance !== null) {
        window.unityInstance.SendMessage('PlaygamaBridge', name, value)
    } else {
        messageQueue.push({ name, value })
    }
}

function flushMessageQueue() {
    while (messageQueue.length > 0) {
        const message = messageQueue.shift()
        if (window.unityInstance !== null) {
            window.unityInstance.SendMessage('PlaygamaBridge', message.name, message.value)
        }
    }
}

function onUnityLoadingProgressChanged(progress) {
    if (progress >= 1) {
        if (progressBarFillingInterval !== null) {
            clearInterval(progressBarFillingInterval)
            progressBarFillingInterval = null
        }
        bridge.setGameLoadingProgress(100)
        return
    }

    if (progressBarCompleteFillingStarted) {
        return
    }

    if (progress >= 0.9) {
        progressBarCompleteFillingStarted = true
        completeProgressBarFilling()
        return
    }

    bridge.setGameLoadingProgress(progress * 100)
}

function completeProgressBarFilling() {
    if (progressBarFillingInterval !== null) {
        return
    }

    let currentPercent = 90
    bridge.setGameLoadingProgress(currentPercent)
    progressBarFillingInterval = setInterval(() => {
        currentPercent++
        if (currentPercent > 99) {
            currentPercent = 99
        }

        bridge.setGameLoadingProgress(currentPercent)

        if (currentPercent >= 99) {
            clearInterval(progressBarFillingInterval)
            progressBarFillingInterval = null
            return
        }
    }, 500)
}

window.addEventListener('pointerdown', () => {
    window.focus()
    CANVAS.focus()
})

// KLG overlay: local pinned SDK, bounded startup, positive viewport and lossless storage.
window.KlgPlaygama = { initialized: false, error: null, ready: false }
function klgFailure(error) {
    window.KlgPlaygama.error = String(error && error.message || error)
    console.error('[KLG Playgama] startup failed', error)
    let panel = document.getElementById('klg-platform-error')
    if (!panel) {
        panel = document.createElement('div')
        panel.id = 'klg-platform-error'
        Object.assign(panel.style, {position:'fixed',inset:'0',zIndex:'2147483647',background:'#151820',color:'white',display:'grid',placeContent:'center',textAlign:'center',fontFamily:'sans-serif'})
        const message = document.createElement('p')
        message.textContent = 'Не удалось загрузить игру. Попробуйте ещё раз.'
        const retry = document.createElement('button')
        retry.textContent = 'Повторить'
        retry.onclick = () => window.location.reload()
        panel.append(message,retry); document.body.appendChild(panel)
    }
}
window.KlgPlaygama.fail = klgFailure
function klgBounded(promise, label, milliseconds = 30000) {
    return new Promise((resolve,reject) => {
        const timer = setTimeout(() => reject(new Error(label + ' timed out')), milliseconds)
        Promise.resolve(promise).then(value => {clearTimeout(timer);resolve(value)}, error => {clearTimeout(timer);reject(error)})
    })
}
function klgLoadScript(src) {
    return klgBounded(new Promise((resolve,reject) => {
        const script=document.createElement('script');script.src=src
        script.onload=resolve;script.onerror=()=>reject(new Error('Could not load '+src))
        document.head.appendChild(script)
    }),src)
}
function klgViewportReady() {
    return CANVAS.getBoundingClientRect().width>0 && CANVAS.getBoundingClientRect().height>0 && window.innerWidth>0 && window.innerHeight>0
}
function klgWaitForViewport() {
    if(klgViewportReady()) return Promise.resolve()
    return new Promise(resolve=>{
        const check=()=>{if(!klgViewportReady())return;window.removeEventListener('resize',check);observer.disconnect();resolve()}
        const observer=new ResizeObserver(check);observer.observe(CANVAS);window.addEventListener('resize',check);check()
    })
}
async function klgStart() {
    try {
        if (!window.bridge) throw new Error('Could not load Playgama Bridge')
        CANVAS.addEventListener('contextmenu', event => event.preventDefault())
        bridge.engine='unity';bridge.gameVersion="1.3.1"
        await klgBounded(bridge.initialize(),'SDK initialization')
        window.KlgPlaygama.initialized=true
        bridge.setGameLoadingProgress(0)
        await klgWaitForViewport()
        await klgLoadScript('Build/fe037ae65547c862834f276b941ed789.loader.js')
        await klgWaitForViewport()
        const instance=await createUnityInstance(CANVAS,{
            dataUrl:'Build/dc9a3097dd876fe32060407acc9f4575.data.unityweb',frameworkUrl:'Build/8aa01bcca9f5745065d0840048120a2f.framework.js.unityweb',codeUrl:'Build/5ce9082b03b05b82afb52afdd92de0eb.wasm.unityweb',
            streamingAssetsUrl:'StreamingAssets',companyName:"DefaultCompany",productName:"ArchervsMonsters",productVersion:"1.3.1"
        },onUnityLoadingProgressChanged)
        window.unityInstance=instance;CANVAS.focus();flushMessageQueue()
    } catch(error) {klgFailure(error)}
}
klgStart()

// The Unity instance can resolve before PlaygamaBridge.Awake. The first snapshot
// is taken after that receiver exists and already includes earlier state changes.
window.KlgPlaygama.connect = function() {
    if (this.connected) return
    this.connected = true
    for (const [event,method] of [['banner_state_changed','OnBannerStateChanged'],['interstitial_state_changed','OnInterstitialStateChanged'],['rewarded_state_changed','OnRewardedStateChanged'],['advanced_banners_state_changed','OnAdvancedBannersStateChanged']])
        bridge.advertisement.on(event,state=>sendMessageToUnity(method,state))
    bridge.platform.on('audio_state_changed',enabled=>sendMessageToUnity('OnAudioStateChanged',String(enabled)))
    bindArcherVK(bridge, window.KlgPlaygama, sendMessageToUnity)
}

const klgInitialValues = new Map()
async function klgRead(key, batch) {
    if (batch) {
        const keys = JSON.parse(batch).keys
        const values = await bridge.storage.get(keys, false)
        if (!Array.isArray(values) || values.length !== keys.length) throw new Error('Incomplete storage response')
        keys.forEach((name, i) => klgInitialValues.set(name, values[i]))
    }
    if (!klgInitialValues.has(key)) return bridge.storage.get([key], false)
    const value = klgInitialValues.get(key)
    klgInitialValues.delete(key)
    return [value]
}
window.KlgPlaygama.storage=function(id,action,key,value){
    let operation
    try {
        operation=action==='read'?klgRead(key,value):action==='write'?bridge.storage.set([key],[value]):bridge.storage.delete([key])
    } catch(error) {operation=Promise.reject(error)}
    const timeout = action==='read' && bridge.platform.id==='yandex' ? 30000 : 15000
    klgBounded(operation,'Storage '+action,timeout).then(data=>{
        const raw=action==='read'?data[0]:null
        const present=raw!==null && raw!==undefined
        const result={id,success:true,present,value:present?(typeof raw==='string'?raw:JSON.stringify(raw)):null}
        window.unityInstance.SendMessage('KlgPlaygamaReceiver','OnStorageResult',JSON.stringify(result))
    },error=>{
        console.error('[KLG Playgama] storage '+action+' failed',error)
        window.unityInstance.SendMessage('KlgPlaygamaReceiver','OnStorageResult',JSON.stringify({id,success:false,error:String(error)}))
    })
}

// platform
window.getPlatformId = function() {
    return bridge.platform.id
}

window.getPlatformLanguage = function() {
    return bridge.platform.language
}

window.getPlatformPayload = function() {
    let payload = bridge.platform.payload
    if (typeof payload === 'string') {
        return payload
    } else {
        return ''
    }
}

window.getPlatformTld = function() {
    let tld = bridge.platform.tld
    if (typeof tld === 'string') {
        return tld
    } else {
        return ''
    }
}

window.getPlatformLaunchSource = function() {
    let launchSource = bridge.platform.launchSource
    if (typeof launchSource === 'string') {
        return launchSource
    } else {
        return ''
    }
}

window.getPlatformData = function() {
    if (bridge.platform.data) {
        return JSON.stringify(bridge.platform.data)
    }

    return ''
}

window.getIsPlatformAudioEnabled = function() {
    return bridge.platform.isAudioEnabled.toString()
}

window.getIsPlatformExternalCallsSupported = function() {
    return bridge.platform.isExternalCallsSupported.toString()
}

window.getIsPlatformExternalLinksAllowed = function() {
    return bridge.platform.isExternalLinksAllowed.toString()
}

window.sendMessageToPlatform = function(message, options) {
    if (options) {
        options = JSON.parse(options)
    }

    bridge.platform.sendMessage(message, options)
    console.info('[ArchervsMonsters]', bridge.platform.id, message)
}

window.sendCustomMessageToPlatform = function(id, options) {
    if (options) {
        options = JSON.parse(options)
    }

    bridge.platform.sendCustomMessage(id, options)
}

window.getServerTime = function() {
    bridge.platform.getServerTime()
        .then(result => {
            sendMessageToUnity('OnGetServerTimeCompleted', result.toString())
        })
        .catch(error => {
            sendMessageToUnity('OnGetServerTimeCompleted', 'false')
        })
}

// analytics
window.analyticsSend = function(eventName, data) {
    if (data) {
        data = JSON.parse(data)
    }

    bridge.analytics.send(eventName, data)
}

// cross promo
window.crossPromoGetGamesList = function() {
    bridge.crossPromo.getGames()
        .then(result => {
            sendMessageToUnity('OnCrossPromoGetGamesListCompletedSuccess', JSON.stringify(result))
        })
        .catch(error => {
            sendMessageToUnity('OnCrossPromoGetGamesListCompletedFailed')
        })
}

window.crossPromoShow = function() {
    bridge.crossPromo.show()
}

window.crossPromoHide = function() {
    bridge.crossPromo.hide()
}

window.getIsCrossPromoVisible = function() {
    return bridge.crossPromo.isVisible.toString()
}

// device
window.getDeviceType = function() {
    return bridge.device.type
}

window.getSafeArea = function() {
    return JSON.stringify(bridge.device.safeArea)
}


// player
window.getIsPlayerAuthorizationSupported = function() {
    return bridge.player.isAuthorizationSupported.toString()
}

window.getIsPlayerAuthorized = function() {
    return bridge.player.isAuthorized.toString()
}

window.getIsPlayerGuest = function() {
    return bridge.player.isGuest.toString()
}

window.getPlayerId = function() {
    if (bridge.player.id) {
        return bridge.player.id.toString()
    }

    return ''
}

window.getPlayerName = function() {
    if (bridge.player.name) {
        return bridge.player.name.toString()
    }

    return ''
}

window.getPlayerPhotos = function() {
    if (bridge.player.photos.length > 0) {
        return JSON.stringify(bridge.player.photos)
    }

    return ''
}

window.getPlayerExtra = function() {
    if (bridge.player.extra) {
        return JSON.stringify(bridge.player.extra)
    }

    return ''
}

window.authorizePlayer = function(options) {
    if (options) {
        options = JSON.parse(options)
    }

    bridge.player.authorize(options)
        .then(() => {
            sendMessageToUnity('OnAuthorizeCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnAuthorizeCompleted', 'false')
        })
}


// storage
window.getStorageData = function(key) {
    let keys = key.split(STORAGE_KEYS_SEPARATOR)

    bridge.storage.get(keys, false)
        .then(data => {
            if (keys.length > 1) {
                let values = []

                for (let i = 0; i < keys.length; i++) {
                    let value = data[i]
                    if (value) {
                        if (typeof value !== 'string') {
                            value = JSON.stringify(value)
                        }

                        values.push(value)
                    } else {
                        values.push('')
                    }
                }

                sendMessageToUnity('OnGetStorageDataSuccess', `${key}${STORAGE_DATA_SEPARATOR}${values.join(STORAGE_VALUES_SEPARATOR)}`)
            } else {
                if (data[0]) {
                    if (typeof data[0] !== 'string') {
                        data = JSON.stringify(data[0])
                    }
                } else {
                    data = ''
                }

                sendMessageToUnity('OnGetStorageDataSuccess', `${key}${STORAGE_DATA_SEPARATOR}${data}`)
            }
        })
        .catch(error => {
            sendMessageToUnity('OnGetStorageDataFailed', key)
        })
}

window.setStorageData = function(key, value) {
    let keys = key.split(STORAGE_KEYS_SEPARATOR)
    let values = value.split(STORAGE_VALUES_SEPARATOR)

    bridge.storage.set(keys, values)
        .then(() => {
            sendMessageToUnity('OnSetStorageDataSuccess', key)
        })
        .catch(error => {
            sendMessageToUnity('OnSetStorageDataFailed', key)
        })
}

window.deleteStorageData = function(key) {
    let keys = key.split(STORAGE_KEYS_SEPARATOR)

    bridge.storage.delete(keys)
        .then(() => {
            sendMessageToUnity('OnDeleteStorageDataSuccess', key)
        })
        .catch(error => {
            sendMessageToUnity('OnDeleteStorageDataFailed', key)
        })
}


// advertisement
window.getInterstitialState = function() {
    if (bridge.advertisement.interstitialState) {
        return bridge.advertisement.interstitialState
    } else {
        return ''
    }
}

window.getIsBannerSupported = function() {
    return bridge.advertisement.isBannerSupported.toString()
}

window.getIsInterstitialSupported = function() {
    return bridge.advertisement.isInterstitialSupported.toString()
}

window.getMinimumDelayBetweenInterstitial = function() {
    return bridge.advertisement.minimumDelayBetweenInterstitial.toString()
}

window.setMinimumDelayBetweenInterstitial = function(options) {
    bridge.advertisement.setMinimumDelayBetweenInterstitial(options)
}

window.getIsRewardedSupported = function() {
    return bridge.advertisement.isRewardedSupported.toString()
}

window.getRewardedPlacement = function() {
    if (bridge.advertisement.rewardedPlacement) {
        return bridge.advertisement.rewardedPlacement
    } else {
        return ''
    }
}

window.showBanner = function(position, placement) {
    bridge.advertisement.showBanner(position, placement)
}

window.hideBanner = function() {
    bridge.advertisement.hideBanner()
}

window.showInterstitial = function(placement) {
    bridge.advertisement.showInterstitial(placement)
}

window.showRewarded = function(placement) {
    bridge.advertisement.showRewarded(placement)
}

window.getIsAdvancedBannersSupported = function() {
    return bridge.advertisement.isAdvancedBannersSupported.toString()
}

window.getAdvancedBannersState = function() {
    if (bridge.advertisement.advancedBannersState) {
        return bridge.advertisement.advancedBannersState
    } else {
        return ''
    }
}

window.showAdvancedBanners = function(placement) {
    bridge.advertisement.showAdvancedBanners(placement)
}

window.hideAdvancedBanners = function() {
    bridge.advertisement.hideAdvancedBanners()
}

window.checkAdBlock = function() {
    bridge.advertisement.checkAdBlock()
        .then(result => {
            sendMessageToUnity('OnCheckAdBlockCompleted', result.toString())
        })
        .catch(error => {
            sendMessageToUnity('OnCheckAdBlockCompleted', 'false')
        })
}


// social
window.getIsShareSupported = function() {
    return bridge.social.isShareSupported.toString()
}

window.getIsInviteFriendsSupported = function() {
    return bridge.social.isInviteFriendsSupported.toString()
}

window.getIsJoinCommunitySupported = function() {
    return bridge.social.isJoinCommunitySupported.toString()
}

window.getIsCreatePostSupported = function() {
    return bridge.social.isCreatePostSupported.toString()
}

window.getIsAddToHomeScreenSupported = function() {
    return bridge.social.isAddToHomeScreenSupported.toString()
}

window.getIsAddToHomeScreenRewardSupported = function() {
    return bridge.social.isAddToHomeScreenRewardSupported.toString()
}

window.getIsAddToFavoritesSupported = function() {
    return bridge.social.isAddToFavoritesSupported.toString()
}

window.getIsAddToFavoritesRewardSupported = function() {
    return bridge.social.isAddToFavoritesRewardSupported.toString()
}

window.getIsRateSupported = function() {
    return bridge.social.isRateSupported.toString()
}

window.getIsPostRewardSupported = function() {
    return bridge.social.isPostRewardSupported.toString()
}

window.share = function(id) {
    bridge.social.share(id || undefined)
        .then(() => {
            sendMessageToUnity('OnShareCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnShareCompleted', 'false')
        })
}

window.inviteFriends = function(id) {
    bridge.social.inviteFriends(id || undefined)
        .then(() => {
            sendMessageToUnity('OnInviteFriendsCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnInviteFriendsCompleted', 'false')
        })
}

window.joinCommunity = function() {
    bridge.social.joinCommunity()
        .then(() => {
            sendMessageToUnity('OnJoinCommunityCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnJoinCommunityCompleted', 'false')
        })
}

window.createPost = function(id, payload) {
    bridge.social.createPost(id || undefined, payload || undefined)
        .then(() => {
            sendMessageToUnity('OnCreatePostCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnCreatePostCompleted', 'false')
        })
}

window.addToHomeScreen = function() {
    bridge.social.addToHomeScreen()
        .then(() => {
            sendMessageToUnity('OnAddToHomeScreenCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnAddToHomeScreenCompleted', 'false')
        })
}

window.addToFavorites = function() {
    bridge.social.addToFavorites()
        .then(() => {
            sendMessageToUnity('OnAddToFavoritesCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnAddToFavoritesCompleted', 'false')
        })
}

window.rate = function() {
    bridge.social.rate()
        .then(() => {
            sendMessageToUnity('OnRateCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnRateCompleted', 'false')
        })
}

window.getAddToHomeScreenReward = function() {
    bridge.social.getAddToHomeScreenReward()
        .then(() => {
            sendMessageToUnity('OnGetAddToHomeScreenRewardCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnGetAddToHomeScreenRewardCompleted', 'false')
        })
}

window.getAddToFavoritesReward = function() {
    bridge.social.getAddToFavoritesReward()
        .then(() => {
            sendMessageToUnity('OnGetAddToFavoritesRewardCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnGetAddToFavoritesRewardCompleted', 'false')
        })
}

window.getPostReward = function() {
    bridge.social.getPostReward()
        .then(data => {
            sendMessageToUnity('OnGetPostRewardCompletedSuccess', data ? JSON.stringify(data) : '[]')
        })
        .catch(error => {
            sendMessageToUnity('OnGetPostRewardCompletedFailed', 'false')
        })
}


// leaderboards
window.getLeaderboardsType = function() {
    return bridge.leaderboards.type
}

window.leaderboardsSetScore = function(id, score) {
    score = parseInt(score)
    bridge.leaderboards.setScore(id, score)
        .then(() => {
            sendMessageToUnity('OnLeaderboardsSetScoreCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnLeaderboardsSetScoreCompleted', 'false')
        })
}

window.leaderboardsGetEntries = function(id, period) {
    bridge.leaderboards.getEntries(id, { period })
        .then(data => {
            if (data) {
                sendMessageToUnity('OnLeaderboardsGetEntriesCompletedSuccess', JSON.stringify(data))
            } else {
                sendMessageToUnity('OnLeaderboardsGetEntriesCompletedSuccess', '')
            }
        })
        .catch(error => {
            sendMessageToUnity('OnLeaderboardsGetEntriesCompletedFailed', 'false')
        })
}

window.leaderboardsShowNativePopup = function(id) {
    bridge.leaderboards.showNativePopup(id)
        .then(() => {
            sendMessageToUnity('OnLeaderboardsShowNativePopupCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnLeaderboardsShowNativePopupCompleted', 'false')
        })
}

window.getIsPaymentsSupported = function() {
    return bridge.payments.isSupported.toString()
}

window.paymentsPurchase = function(id, options) {
    if (options) {
        options = JSON.parse(options)
    }

    bridge.payments.purchase(id, options)
        .then(data => {
            if (data) {
                if (typeof data !== 'string') {
                    data = JSON.stringify(data)
                }

                sendMessageToUnity('OnPaymentsPurchaseCompleted', data)
            } else {
                sendMessageToUnity('OnPaymentsPurchaseCompleted', '')
            }
        })
        .catch(error => {
            sendMessageToUnity('OnPaymentsPurchaseFailed', '')
        })
}

window.paymentsConsumePurchase = function(id) {
    bridge.payments.consumePurchase(id)
        .then(data => {
            if (data) {
                if (typeof data !== 'string') {
                    data = JSON.stringify(data)
                }

                sendMessageToUnity('OnPaymentsConsumePurchaseCompleted', data)
            } else {
                sendMessageToUnity('OnPaymentsConsumePurchaseCompleted', '')
            }
        })
        .catch(error => {
            sendMessageToUnity('OnPaymentsConsumePurchaseFailed', '')
        })
}

window.paymentsGetCatalog = function() {
    bridge.payments.getCatalog()
        .then(data => {
            if (data) {
                if (typeof data !== 'string') {
                    data = JSON.stringify(data)
                }

                sendMessageToUnity('OnPaymentsGetCatalogCompletedSuccess', data)
            } else {
                sendMessageToUnity('OnPaymentsGetCatalogCompletedSuccess', '')
            }
        })
        .catch(error => {
            sendMessageToUnity('OnPaymentsGetCatalogCompletedFailed', '')
        })
}

window.paymentsGetPurchases = function() {
    bridge.payments.getPurchases()
        .then(data => {
            if (data) {
                if (typeof data !== 'string') {
                    data = JSON.stringify(data)
                }

                sendMessageToUnity('OnPaymentsGetPurchasesCompletedSuccess', data)
            } else {
                sendMessageToUnity('OnPaymentsGetPurchasesCompletedSuccess', '')
            }
        })
        .catch(error => {
            sendMessageToUnity('OnPaymentsGetPurchasesCompletedFailed', '')
        })
}

window.getIsRemoteConfigSupported = function() {
    return bridge.remoteConfig.isSupported.toString()
}

window.remoteConfigSetContext = function(parameters) {
    if (parameters) {
        parameters = JSON.parse(parameters)
    }

    bridge.remoteConfig.setContext(parameters)
}

window.remoteConfigGet = function() {
    bridge.remoteConfig.get()
        .then(data => {
            if (typeof data !== 'string') {
                data = JSON.stringify(data)
            }

            sendMessageToUnity('OnRemoteConfigGetSuccess', data)
        })
        .catch(error => {
            sendMessageToUnity('OnRemoteConfigGetFailed', '')
        })
}

window.achievementsUnlock = function(id) {
    bridge.achievements.unlock(id)
        .then(() => {
            sendMessageToUnity('OnAchievementsUnlockCompleted', 'true')
        })
        .catch(error => {
            sendMessageToUnity('OnAchievementsUnlockCompleted', 'false')
        })
}

window.achievementsGetAchievements = function() {
    bridge.achievements.getAchievements()
        .then(data => {
            if (data) {
                sendMessageToUnity('OnAchievementsGetAchievementsCompletedSuccess', JSON.stringify(data))
            } else {
                sendMessageToUnity('OnAchievementsGetAchievementsCompletedSuccess', '')
            }
        })
        .catch(error => {
            sendMessageToUnity('OnAchievementsGetAchievementsCompletedFailed', 'false')
        })
}

// tasks
window.tasksGetTasks = function() {
    bridge.tasks.getTasks()
        .then(data => {
            sendMessageToUnity('OnTasksGetTasksCompletedSuccess', data ? JSON.stringify(data) : '[]')
        })
        .catch(error => {
            sendMessageToUnity('OnTasksGetTasksCompletedFailed', 'false')
        })
}

window.tasksAddProgress = function(options) {
    options = JSON.parse(options)

    bridge.tasks.addProgress(options.metric, options.amount)
        .then(() => {
            sendMessageToUnity('OnTasksAddProgressCompletedSuccess', '')
        })
        .catch(error => {
            sendMessageToUnity('OnTasksAddProgressCompletedFailed', 'false')
        })
}

window.tasksClaimReward = function(options) {
    options = JSON.parse(options)

    bridge.tasks.claimReward(options.id)
        .then(claimed => {
            sendMessageToUnity('OnTasksClaimRewardCompletedSuccess', claimed ? 'true' : 'false')
        })
        .catch(error => {
            sendMessageToUnity('OnTasksClaimRewardCompletedFailed', 'false')
        })
}

// daily rewards
window.dailyRewardsGetRewards = function() {
    bridge.dailyRewards.getRewards()
        .then(data => {
            sendMessageToUnity('OnDailyRewardsGetRewardsCompletedSuccess', data ? JSON.stringify(data) : '[]')
        })
        .catch(error => {
            sendMessageToUnity('OnDailyRewardsGetRewardsCompletedFailed', 'false')
        })
}

window.dailyRewardsGetCurrentDay = function() {
    bridge.dailyRewards.getCurrentDay()
        .then(day => {
            sendMessageToUnity('OnDailyRewardsGetCurrentDayCompletedSuccess', day.toString())
        })
        .catch(error => {
            sendMessageToUnity('OnDailyRewardsGetCurrentDayCompletedFailed', 'false')
        })
}

window.dailyRewardsGetCurrentReward = function() {
    bridge.dailyRewards.getCurrentReward()
        .then(reward => {
            sendMessageToUnity('OnDailyRewardsGetCurrentRewardCompletedSuccess', reward ? reward.toString() : '')
        })
        .catch(error => {
            sendMessageToUnity('OnDailyRewardsGetCurrentRewardCompletedFailed', 'false')
        })
}

window.dailyRewardsClaimCurrentReward = function() {
    bridge.dailyRewards.claimCurrentReward()
        .then(claimed => {
            sendMessageToUnity('OnDailyRewardsClaimCurrentRewardCompletedSuccess', claimed ? 'true' : 'false')
        })
        .catch(error => {
            sendMessageToUnity('OnDailyRewardsClaimCurrentRewardCompletedFailed', 'false')
        })
}

// notifications
window.getIsNotificationsSupported = function() {
    return bridge.notifications.isSupported.toString()
}

window.notificationsSchedule = function(options) {
    options = JSON.parse(options)

    bridge.notifications.schedule(options)
        .then(() => {
            sendMessageToUnity('OnNotificationsScheduleCompletedSuccess', '')
        })
        .catch(error => {
            sendMessageToUnity('OnNotificationsScheduleCompletedFailed', 'false')
        })
}

window.notificationsCancel = function(id) {
    bridge.notifications.cancel(id)
        .then(() => {
            sendMessageToUnity('OnNotificationsCancelCompletedSuccess', '')
        })
        .catch(error => {
            sendMessageToUnity('OnNotificationsCancelCompletedFailed', 'false')
        })
}

window.notificationsCancelAll = function() {
    bridge.notifications.cancelAll()
        .then(() => {
            sendMessageToUnity('OnNotificationsCancelAllCompletedSuccess', '')
        })
        .catch(error => {
            sendMessageToUnity('OnNotificationsCancelAllCompletedFailed', 'false')
        })
}

// multiplayer
// Unity's JsonUtility cannot parse free-form objects, so a flat object (properties, message data,
// sync state) goes as a list of typed values and becomes Dictionary<string, object> in C#
function toMultiplayerValueList(object) {
    if (!object || typeof object !== 'object' || Array.isArray(object)) {
        return []
    }

    return Object.keys(object).map(key => {
        const value = object[key]
        const type = typeof value === 'number' || typeof value === 'boolean' ? typeof value : 'string'
        return {
            key,
            type,
            stringValue: type === 'string' ? (typeof value === 'string' ? value : JSON.stringify(value)) : '',
            numberValue: type === 'number' ? value : 0,
            boolValue: type === 'boolean' ? value : false,
        }
    })
}

function prepareMultiplayerObject(value) {
    const prepared = Object.assign({}, value, { propertyList: toMultiplayerValueList(value.properties) })
    delete prepared.properties
    // Room list items also carry the filter the room was created with
    if (prepared.filter) {
        prepared.filterList = toMultiplayerValueList(prepared.filter)
        delete prepared.filter
    }
    return prepared
}

function stringifyMultiplayerObject(value) {
    return value ? JSON.stringify(prepareMultiplayerObject(value)) : ''
}

function stringifyMultiplayerList(values) {
    return JSON.stringify((values || []).map(prepareMultiplayerObject))
}

function prepareMultiplayerMessage(message) {
    return {
        type: message.type,
        dataList: toMultiplayerValueList(message.data),
        from: message.from,
    }
}

// Messages wait here and C# takes them once per frame, see PlaygamaBridgeMultiplayerTakeMessages
const multiplayerMessageQueue = []

function takeMultiplayerMessages() {
    if (multiplayerMessageQueue.length === 0) {
        return ''
    }

    return JSON.stringify(multiplayerMessageQueue.splice(0).map(prepareMultiplayerMessage))
}

// Other events go right away, so queued messages are delivered first to keep the order
function sendMultiplayerEventToUnity(name, value) {
    if (multiplayerMessageQueue.length > 0) {
        sendMessageToUnity('OnMultiplayerMessagesReceived', takeMultiplayerMessages())
    }

    sendMessageToUnity(name, value)
}

function subscribeMultiplayerEvents() {
    bridge.multiplayer.on('multiplayer_state_changed', state => sendMultiplayerEventToUnity('OnMultiplayerStateChanged', state))
    bridge.multiplayer.on('multiplayer_room_left', reason => sendMultiplayerEventToUnity('OnMultiplayerRoomLeft', reason))
    bridge.multiplayer.on('multiplayer_room_updated', room => sendMultiplayerEventToUnity('OnMultiplayerRoomUpdated', stringifyMultiplayerObject(room)))
    bridge.multiplayer.on('multiplayer_player_joined', player => sendMultiplayerEventToUnity('OnMultiplayerPlayerJoined', stringifyMultiplayerObject(player)))
    bridge.multiplayer.on('multiplayer_player_left', player => sendMultiplayerEventToUnity('OnMultiplayerPlayerLeft', stringifyMultiplayerObject(player)))
    bridge.multiplayer.on('multiplayer_player_updated', player => sendMultiplayerEventToUnity('OnMultiplayerPlayerUpdated', stringifyMultiplayerObject(player)))
    bridge.multiplayer.on('multiplayer_host_changed', player => sendMultiplayerEventToUnity('OnMultiplayerHostChanged', stringifyMultiplayerObject(player)))
    bridge.multiplayer.on('multiplayer_message_received', message => multiplayerMessageQueue.push(message))
    bridge.multiplayer.on('multiplayer_sync_state_received', state => sendMultiplayerEventToUnity('OnMultiplayerSyncStateReceived', JSON.stringify(toMultiplayerValueList(state))))
}

function getMultiplayerErrorCode(error) {
    return (error && error.code) || ''
}

window.getIsMultiplayerSupported = function() {
    return Boolean(bridge.multiplayer && bridge.multiplayer.isSupported).toString()
}

// Room state in one call: C# caches it and asks again only after a multiplayer event
window.getMultiplayerSnapshot = function() {
    const multiplayer = bridge.multiplayer
    return JSON.stringify({
        state: multiplayer.state,
        isInRoom: multiplayer.isInRoom,
        isHost: multiplayer.isHost,
        playerId: multiplayer.playerId || '',
        hostId: multiplayer.hostId || '',
        roomId: multiplayer.roomId || '',
        room: multiplayer.room ? prepareMultiplayerObject(multiplayer.room) : null,
        players: multiplayer.players.map(prepareMultiplayerObject),
    })
}

window.takeMultiplayerMessages = takeMultiplayerMessages

window.getIsMultiplayerInviteSupported = function() {
    return bridge.multiplayer.isInviteSupported.toString()
}

window.getMultiplayerLaunchRoomId = function() {
    return bridge.multiplayer.launchRoomId || ''
}

window.getMultiplayerRegion = function() {
    return bridge.multiplayer.region || ''
}

window.getMultiplayerSyncState = function() {
    return JSON.stringify(toMultiplayerValueList(bridge.multiplayer.syncState))
}

window.multiplayerCreateRoom = function(options) {
    options = JSON.parse(options)

    bridge.multiplayer.createRoom(options)
        .then(roomId => {
            sendMessageToUnity('OnMultiplayerCreateRoomCompletedSuccess', roomId)
        })
        .catch(error => {
            sendMessageToUnity('OnMultiplayerCreateRoomCompletedFailed', getMultiplayerErrorCode(error))
        })
}

window.multiplayerJoinRoom = function(roomId, options) {
    options = JSON.parse(options)

    bridge.multiplayer.joinRoom(roomId, options)
        .then(() => {
            sendMessageToUnity('OnMultiplayerJoinRoomCompletedSuccess', '')
        })
        .catch(error => {
            sendMessageToUnity('OnMultiplayerJoinRoomCompletedFailed', getMultiplayerErrorCode(error))
        })
}

window.multiplayerJoinOrCreateRoom = function(options) {
    options = JSON.parse(options)

    bridge.multiplayer.joinOrCreateRoom(options)
        .then(roomId => {
            sendMessageToUnity('OnMultiplayerJoinOrCreateRoomCompletedSuccess', roomId)
        })
        .catch(error => {
            sendMessageToUnity('OnMultiplayerJoinOrCreateRoomCompletedFailed', getMultiplayerErrorCode(error))
        })
}

window.multiplayerGetRooms = function(options) {
    options = JSON.parse(options)

    bridge.multiplayer.getRooms(options)
        .then(rooms => {
            sendMessageToUnity('OnMultiplayerGetRoomsCompletedSuccess', stringifyMultiplayerList(rooms))
        })
        .catch(error => {
            sendMessageToUnity('OnMultiplayerGetRoomsCompletedFailed', getMultiplayerErrorCode(error))
        })
}

window.multiplayerGetRegions = function() {
    bridge.multiplayer.getRegions()
        .then(regions => {
            sendMessageToUnity('OnMultiplayerGetRegionsCompletedSuccess', JSON.stringify(regions))
        })
        .catch(error => {
            sendMessageToUnity('OnMultiplayerGetRegionsCompletedFailed', getMultiplayerErrorCode(error))
        })
}

window.multiplayerSetRegion = function(region) {
    bridge.multiplayer.setRegion(region)
}

window.multiplayerInviteToRoom = function(options) {
    options = JSON.parse(options)

    bridge.multiplayer.inviteToRoom(options)
        .then(() => {
            sendMessageToUnity('OnMultiplayerInviteToRoomCompletedSuccess', '')
        })
        .catch(error => {
            sendMessageToUnity('OnMultiplayerInviteToRoomCompletedFailed', getMultiplayerErrorCode(error))
        })
}

window.multiplayerLeaveRoom = function() {
    bridge.multiplayer.leaveRoom()
}

window.multiplayerSetRoomOpen = function(isOpen) {
    bridge.multiplayer.setRoomOpen(isOpen === 'true')
}

window.multiplayerSetRoomVisible = function(isVisible) {
    bridge.multiplayer.setRoomVisible(isVisible === 'true')
}

window.multiplayerSetRoomProperties = function(properties) {
    bridge.multiplayer.setRoomProperties(JSON.parse(properties))
}

window.multiplayerSetPlayerProperties = function(properties) {
    bridge.multiplayer.setPlayerProperties(JSON.parse(properties))
}

// to: 'all' / 'others' / 'host', a player id or a JSON array of player ids
window.multiplayerSend = function(type, data, to) {
    if (data) {
        data = JSON.parse(data)
    }

    bridge.multiplayer.send(type, data, { to: to.charAt(0) === '[' ? JSON.parse(to) : to })
}

window.multiplayerSetSyncState = function(state) {
    bridge.multiplayer.setSyncState(JSON.parse(state))
}
