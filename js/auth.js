// Browser shortcut deterrent only; client-side code is not a security boundary.
(function(){
  window.addEventListener('keydown',function(e){
    const k=e.key.toLowerCase();
    if(k==='f12'||((e.ctrlKey||e.metaKey)&&e.shiftKey&&['i','j','c','k'].includes(k))||(e.metaKey&&e.altKey&&['i','j','c'].includes(k))||((e.ctrlKey||e.metaKey)&&k==='u')){e.preventDefault();e.stopImmediatePropagation();}
  },true);
  window.addEventListener('contextmenu',e=>{if(!e.target.closest('input,textarea,[contenteditable=true]'))e.preventDefault();},true);
})();
(function(){
  'use strict';

  let mode = 'login';
  let sb = null;
  let initialized = false;
  let fallbackDeviceId = null;
  let authorizationTimer = null, authorizationCheckBusy = false, sessionUser = null;

  const $ = id => document.getElementById(id);

  function isAlreadyRegisteredSignup(error, data){
    // Supabase 为避免邮箱枚举，重复注册时可能返回 200，
    // 并把已有用户的 identities 返回为空数组，而不是返回 error。
    const code = String(error && error.code || '').toLowerCase();
    const message = String(error && error.message || '').toLowerCase();
    const duplicateCodes = ['user_already_exists', 'email_exists'];
    if(duplicateCodes.includes(code)) return true;
    if(/already\\s+(registered|exists)|user\\s+already|email.*(already|registered|taken)/i.test(message)){
      return true;
    }

    const identities = data && data.user && data.user.identities;
    return Array.isArray(identities) && identities.length === 0;
  }

  function setStatus(message, className){
    const element = $('auth-status');
    if(!element) return;
    element.textContent = message || '';
    element.className = 'auth-status' + (className ? ' ' + className : '');
  }

  function showAuthScreen(message, className){
    const screen = $('screen-auth');
    if(screen) screen.classList.add('active');
    if(message !== undefined) setStatus(message, className);
  }

  function hideAuthScreen(){
    const screen = $('screen-auth');
    if(screen) screen.classList.remove('active');
  }

  function setMode(nextMode){
    mode = nextMode === 'signup' ? 'signup' : 'login';
    document.querySelectorAll('.auth-tab').forEach(tab => {
      const active = tab.dataset.mode === mode;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const submit = $('auth-submit');
    if(submit) submit.textContent = mode === 'signup' ? '注册' : '登录';
    const password = $('auth-password');
    if(password) password.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
    setStatus('');
  }

  function wireTabs(){
    document.querySelectorAll('.auth-tab').forEach(tab => {
      // 明确使用 click 监听；即使 Supabase 未加载，模式切换也必须可用。
      tab.addEventListener('click', event => {
        event.preventDefault();
        setMode(tab.dataset.mode);
      });
    });
  }

  function wireForm(){
    const form = $('auth-form');
    if(!form) return;

    form.addEventListener('submit', async event => {
      // 无论 Supabase 是否可用，都先阻止浏览器原生提交，避免页面刷新并清空输入框。
      event.preventDefault();
      event.stopPropagation();

      const submit = $('auth-submit');
      if(!submit || submit.disabled) return;

      const email = ($('auth-email')?.value || '').trim();
      const password = $('auth-password')?.value || '';
      if(!email || !password){
        setStatus('请输入邮箱和密码。', 'err');
        return;
      }
      if(!sb){
        setStatus('登录服务尚未就绪。请检查网络连接后刷新页面；如果仍然失败，请联系管理员。', 'err');
        return;
      }

      submit.disabled = true;
      submit.textContent = mode === 'signup' ? '正在注册…' : '正在登录…';

      try{
        if(mode === 'signup'){
          setStatus('正在注册，请稍候…');
          const {data, error} = await sb.auth.signUp({email, password});

          // 先识别 Supabase 的“空 identities”重复账号响应，
          // 否则会把已注册邮箱误报为注册成功。
          if(isAlreadyRegisteredSignup(error, data)){
            setStatus('该邮箱已经注册，请切换到“登录”并使用原账号密码登录。', 'err');
            return;
          }
          if(error) throw error;
          if(!data || !data.user){
            throw new Error('注册服务未返回有效账号信息，请稍后重试。');
          }

          if(data && data.session){
            // 注册即登录的项目也先退出本地会话；新账号需完成管理员授权后才能进入游戏。
            await signOutLocal();
            setStatus('注册成功！账号尚未授权，请联系客服开通后再登录。', 'ok');
          }else{
            setStatus('注册申请已提交！请前往邮箱完成验证；验证后请联系客服开通游戏权限。', 'ok');
          }
        }else{
          setStatus('正在验证账号…');
          const {data, error} = await sb.auth.signInWithPassword({email, password});
          if(error) throw error;
          if(!data || !data.user) throw new Error('登录未返回有效账号，请重试。');

          const authorization = await checkAuthorized(data.user);
          if(!authorization.ok){
            await signOutLocal();
            setStatus(authorization.reason, 'err');
            return;
          }

          const device = await registerLoginDevice();
          if(!device.ok){
            // 第三台设备即使密码正确也不能保留本地登录会话。
            await signOutLocal();
            setStatus(device.reason, 'err');
            return;
          }

          await enterGame(data.user);
        }
      }catch(error){
        setStatus(error && error.message ? error.message : '操作失败，请检查网络后重试。', 'err');
      }finally{
        submit.disabled = false;
        submit.textContent = mode === 'signup' ? '注册' : '登录';
      }
    });
  }

  function loadFallbackSupabase(){
    if(window.supabase) return Promise.resolve(true);
    return new Promise(resolve => {
      const script = document.createElement('script');
      script.src = 'https://unpkg.com/@supabase/supabase-js@2/dist/umd/supabase.js';
      script.async = true;
      script.onload = () => resolve(!!window.supabase);
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    });
  }

  function getDeviceIdentity(){
    let deviceId = null;
    try{
      deviceId = localStorage.getItem('cardz_login_device_v1');
      if(!deviceId){
        deviceId = window.crypto && typeof window.crypto.randomUUID === 'function'
          ? window.crypto.randomUUID()
          : 'cardz-' + Date.now().toString(36) + '-' +
            Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
        localStorage.setItem('cardz_login_device_v1', deviceId);
      }
    }catch(error){
      // 浏览器禁用本地存储时仅能在当前页面会话内保持设备标识。
      if(!fallbackDeviceId){
        fallbackDeviceId = 'cardz-' + Date.now().toString(36) + '-' +
          Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      }
      deviceId = fallbackDeviceId;
    }

    const userAgent = (navigator && navigator.userAgent) || '';
    const platform = /iPhone|iPad|iPod|Android|Windows|Macintosh|Linux/i.exec(userAgent);
    const browser = /Edg\//.test(userAgent) ? 'Edge' :
      (/Firefox\//.test(userAgent) ? 'Firefox' :
      (/Chrome\//.test(userAgent) ? 'Chrome' :
      (/Safari\//.test(userAgent) ? 'Safari' : '浏览器')));
    return {
      deviceId,
      label: (platform ? platform[0] : '未知系统') + ' / ' + browser
    };
  }

  async function checkAuthorized(user){
    const {data, error} = await sb
      .from('profiles')
      .select('is_authorized')
      .eq('id', user.id)
      .maybeSingle();
    if(error) return {ok:false, reason:'查询授权状态失败：' + error.message};
    if(!data) return {ok:false, reason:'账号未被授权，请联系客服。'};
    return {
      ok: !!data.is_authorized,
      reason: data.is_authorized ? '' : '该账号尚未被授权，请联系客服。'
    };
  }

  async function registerLoginDevice(){
    const device = getDeviceIdentity();
    try{
      const {data, error} = await sb.rpc('register_login_device', {
        p_device_id: device.deviceId,
        p_device_label: device.label
      });
      if(error){
        return {
          ok:false,
          reason:'设备数量校验失败：' + error.message +
            '。请确认管理员已在 Supabase 执行更新版 supabase/schema.sql。'
        };
      }
      const result = Array.isArray(data) ? data[0] : data;
      if(!result || result.ok !== true){
        return {
          ok:false,
          reason:(result && result.reason) || '设备校验未通过，请联系管理员。'
        };
      }
      return {ok:true};
    }catch(error){
      return {
        ok:false,
        reason:'设备数量校验失败：' + (error && error.message ? error.message : '网络错误')
      };
    }
  }

  async function signOutLocal(){
    if(!sb) return;
    try{
      // 只清除当前设备的会话，不影响另外一台已登记设备。
      await sb.auth.signOut({scope:'local'});
    }catch(error){
      // 退出失败不覆盖原始的设备限制错误提示。
    }
  }

  async function enterGame(user){
    sessionUser=user; startAuthorizationWatch(user);
    showAuthScreen('正在加载游戏资源，请稍候…');
    try{
      if(window.ASSET_LOADER){
        await window.ASSET_LOADER.loadAssets(sb, (name, index, total) => {
          setStatus('正在加载素材 (' + index + '/' + total + ')…');
        });
      }
      await window.ENGINE_LOADER.loadEngine(sb, (name, index, total) => {
        setStatus('正在加载游戏资源 (' + index + '/' + total + ')…');
      });

      if(window.STORE && window.STORE.cloudInit){
        await window.STORE.cloudInit(sb, user.id);
        if(window.UI_REFRESH_AFTER_CLOUD_SYNC) window.UI_REFRESH_AFTER_CLOUD_SYNC();
      }

      const playButton = $('btn-play');
      if(window.CARDZ_UI_READY !== true && (!playButton || typeof playButton.onclick !== 'function')){
        throw new Error('主菜单初始化失败，请刷新页面并确认网页及私有引擎均已更新。');
      }

      hideAuthScreen();
      const account = $('menu-account');
      if(account) account.textContent = '已登录：' + (user.email || '');
    }catch(error){
      showAuthScreen('加载游戏失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    }
  }

  async function boot(){
    setStatus('正在连接…');
    const {data, error} = await sb.auth.getSession();
    if(error) throw error;
    const session = data && data.session;
    if(session && session.user){
      const authorization = await checkAuthorized(session.user);
      if(!authorization.ok){
        await signOutLocal();
        showAuthScreen(authorization.reason, 'err');
        return;
      }

      const device = await registerLoginDevice();
      if(!device.ok){
        await signOutLocal();
        showAuthScreen(device.reason, 'err');
        return;
      }
      await enterGame(session.user);
      return;
    }
    showAuthScreen('请登录，或注册新账号。');
  }


  function stopAuthorizationWatch(){ if(authorizationTimer){clearInterval(authorizationTimer);authorizationTimer=null;} }
  async function revalidateAuthorization(user){
    if(!sb||!user||authorizationCheckBusy)return;
    authorizationCheckBusy=true;
    try{
      const result=await checkAuthorized(user);
      if(!result.ok){ stopAuthorizationWatch(); if(window.STORE&&window.STORE.cloudInit){} await signOutLocal(); sessionUser=null; showAuthScreen('游戏授权已失效：'+result.reason+'。当前会话已退出。','err'); }
    }catch(error){ /* 短暂网络故障不立即踢出；下次定时或页面恢复时重试 */ }
    finally{authorizationCheckBusy=false;}
  }
  function startAuthorizationWatch(user){
    stopAuthorizationWatch();
    authorizationTimer=setInterval(()=>revalidateAuthorization(user),60000);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)revalidateAuthorization(user);});
    window.addEventListener('focus',()=>revalidateAuthorization(user));
  }
  async function manageDevices(){
    if(!sb){setStatus('登录服务尚未就绪。','err');return;}
    try{
      const {data,error}=await sb.rpc('list_my_login_devices'); if(error)throw error;
      const rows=Array.isArray(data)?data:[];
      if(!rows.length){alert('没有登记的设备。');return;}
      const current=getDeviceIdentity().deviceId;
      const lines=rows.map((d,i)=>(i+1)+'. '+d.device_label+' · 最近活动 '+new Date(d.last_seen).toLocaleString()+(d.device_id===current?'（当前设备）':''));
      const choices=rows.filter(d=>d.device_id!==current);
      if(!choices.length){alert('当前只有本设备登记。');return;}
      const promptText='已登记设备：\n'+lines.join('\n')+'\n\n输入要解绑的设备序号（不能解绑当前设备）：';
      const answer=window.prompt(promptText); if(answer===null)return;
      const index=Number(answer)-1, chosen=rows[index];
      if(!chosen||chosen.device_id===current){alert('序号无效，或不能解绑当前设备。');return;}
      if(!window.confirm('确定解绑 '+chosen.device_label+'？该设备下次访问时需要重新登记。'))return;
      const removed=await sb.rpc('remove_my_login_device',{p_device_id:chosen.device_id,p_current_device_id:current}); if(removed.error)throw removed.error;
      const result=Array.isArray(removed.data)?removed.data[0]:removed.data;
      if(result&&result.ok===false)throw new Error(result.reason||'解绑失败');
      alert('设备已解绑。');
    }catch(error){alert('设备管理失败：'+(error&&error.message||'未知错误'));}
  }

  async function initialize(){
    if(initialized) return;
    initialized = true;

    // 先绑定界面，再初始化网络服务，避免 CDN 加载失败时按钮完全失效。
    wireTabs();
    wireForm();
    setMode('login');

    if(!window.supabase){
      setStatus('正在连接登录服务…');
      const loaded = await loadFallbackSupabase();
      if(!loaded){
        setStatus('登录服务加载失败。请检查手机/电脑网络，刷新页面后重试。登录和注册按钮仍可正常切换。', 'err');
        return;
      }
    }

    if(!window.SUPABASE_URL || !window.SUPABASE_ANON_KEY ||
       window.SUPABASE_URL.indexOf('YOUR-PROJECT-REF') >= 0){
      setStatus('尚未正确配置 Supabase，请联系管理员。', 'err');
      return;
    }

    try{
      sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
      window.SB = sb;
      await boot();
    }catch(error){
      showAuthScreen('登录服务初始化失败：' + (error && error.message ? error.message : '未知错误'), 'err');
    }
  }

  if(document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', initialize, {once:true});
  }else{
    initialize();
  }

  window.AUTH = {
    manageDevices,
    logout: async function(){ stopAuthorizationWatch(); sessionUser=null; await signOutLocal(); location.reload(); }
  };
  document.addEventListener('DOMContentLoaded',()=>{const account=$('menu-account');if(account){account.title='点击管理登录设备';account.style.cursor='pointer';account.addEventListener('click',manageDevices);}});
})();