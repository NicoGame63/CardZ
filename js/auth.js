(function(){
  'use strict';

  if(!window.supabase || !window.SUPABASE_URL || window.SUPABASE_URL.indexOf('YOUR-PROJECT-REF')>=0){
    // 还没有配置 supabase-config.js，直接提示，不再往下走
    document.addEventListener('DOMContentLoaded',()=>{
      setStatus('尚未配置 Supabase（请编辑 js/supabase-config.js）','err');
    });
    return;
  }

  const sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
  window.SB = sb; // 方便调试 / 供引擎内 storage.js 使用

  let mode='login'; // 'login' | 'signup'
  const $=id=>document.getElementById(id);

  function setStatus(msg,cls){
    const el=$('auth-status');
    if(!el) return;
    el.textContent=msg||'';
    el.className='auth-status'+(cls?(' '+cls):'');
  }

  function showAuthScreen(msg,cls){
    $('screen-auth').classList.add('active');
    if(msg!==undefined) setStatus(msg,cls);
  }

  function hideAuthScreen(){
    $('screen-auth').classList.remove('active');
  }

  async function checkAuthorized(user){
    const {data,error}=await sb.from('profiles').select('is_authorized').eq('id',user.id).maybeSingle();
    if(error){ return {ok:false,reason:'查询授权状态失败：'+error.message}; }
    if(!data){ return {ok:false,reason:'账号未被授权，请联系客服。'}; }
    return {ok:!!data.is_authorized,reason:data.is_authorized?'':'该账号尚未被授权，请联系客服。'};
  }

  let fallbackDeviceId=null;
  function getDeviceIdentity(){
    let deviceId=null;
    try{
      deviceId=localStorage.getItem('cardz_login_device_v1');
      if(!deviceId){
        deviceId=window.crypto&&typeof window.crypto.randomUUID==='function'
          ?window.crypto.randomUUID()
          :'cardz-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2);
        localStorage.setItem('cardz_login_device_v1',deviceId);
      }
    }catch(e){
      // 禁用本地存储时仅能在当前页面会话内保持标识。
      if(!fallbackDeviceId) fallbackDeviceId='cardz-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2);
      deviceId=fallbackDeviceId;
    }
    const ua=(navigator&&navigator.userAgent)||'';
    const platform=/iPhone|iPad|iPod|Android|Windows|Macintosh|Linux/i.exec(ua);
    const browser=/Edg\//.test(ua)?'Edge':(/Firefox\//.test(ua)?'Firefox':(/Chrome\//.test(ua)?'Chrome':(/Safari\//.test(ua)?'Safari':'浏览器')));
    return {deviceId,label:(platform?platform[0]:'未知系统')+' / '+browser};
  }

  async function registerLoginDevice(){
    const device=getDeviceIdentity();
    try{
      const {data,error}=await sb.rpc('register_login_device',{
        p_device_id:device.deviceId,
        p_device_label:device.label
      });
      if(error){
        return {ok:false,reason:'设备数量校验失败：'+error.message+'。请先在 Supabase SQL Editor 执行更新后的 supabase/schema.sql。'};
      }
      const result=Array.isArray(data)?data[0]:data;
      if(!result||result.ok!==true){
        return {ok:false,reason:(result&&result.reason)||'设备校验未通过，请联系管理员。'};
      }
      return {ok:true};
    }catch(e){
      return {ok:false,reason:'设备数量校验失败：'+(e.message||'网络错误')};
    }
  }

  async function enterGame(user){
    showAuthScreen('正在加载游戏资源，请稍候…');
    try{
      // 先拉素材：内部会装好路径拦截，引擎脚本执行时才能正确取到 assets/*
      if(window.ASSET_LOADER){
        await window.ASSET_LOADER.loadAssets(sb,(name,i,total)=>{
          setStatus('正在加载素材 ('+i+'/'+total+')…');
        });
      }
      await window.ENGINE_LOADER.loadEngine(sb,(name,i,total)=>{
        setStatus('正在加载游戏资源 ('+i+'/'+total+')…');
      });
      // 引擎加载完成后，STORE / GAME / UI 均已挂载到 window 上
      if(window.STORE && window.STORE.cloudInit){
        await window.STORE.cloudInit(sb,user.id);
        if(window.UI_REFRESH_AFTER_CLOUD_SYNC) window.UI_REFRESH_AFTER_CLOUD_SYNC();
      }
      // 新版引擎必须完成 UI 初始化；兼容仍在部署中的旧引擎。
      if(window.CARDZ_UI_READY!==true && typeof document.getElementById('btn-play').onclick!=='function'){
        throw new Error('主菜单初始化失败，请刷新页面并确认网页及私有引擎均已更新。');
      }
      hideAuthScreen();
      const acc=$('menu-account');
      if(acc) acc.textContent='已登录：'+user.email;
    }catch(e){
      showAuthScreen('加载游戏失败：'+e.message,'err');
    }
  }

  async function boot(){
    setStatus('正在连接…');
    const {data:{session}}=await sb.auth.getSession();
    if(session && session.user){
      const {ok,reason}=await checkAuthorized(session.user);
      if(!ok){ showAuthScreen('已登录：'+session.user.email+'\n'+reason,'err'); return; }
      const device=await registerLoginDevice();
      if(!device.ok){ showAuthScreen('已登录：'+session.user.email+'\n'+device.reason,'err'); return; }
      await enterGame(session.user);
      return;
      return;
    }
    showAuthScreen('请登录，或注册新账号。');
  }

  function wireTabs(){
    document.querySelectorAll('.auth-tab').forEach(tab=>{
      tab.onclick=()=>{
        document.querySelectorAll('.auth-tab').forEach(t=>t.classList.remove('active'));
        tab.classList.add('active');
        mode=tab.dataset.mode;
        $('auth-submit').textContent=mode==='signup'?'注册':'登录';
        setStatus('');
      };
    });
  }

  function wireForm(){
    $('auth-form').addEventListener('submit',async(e)=>{
      e.preventDefault();
      const email=$('auth-email').value.trim();
      const password=$('auth-password').value;
      if(!email||!password) return;
      $('auth-submit').disabled=true;
      try{
        if(mode==='signup'){
          setStatus('正在注册…');
          const {data,error}=await sb.auth.signUp({email,password});
          if(error) throw error;
          if(data.session){
            // 项目关闭了邮箱确认，注册即登录
            setStatus('注册成功。','ok');
          }else{
            setStatus('注册成功！请前往邮箱完成验证。','ok');
          }
        }else{
          setStatus('正在登录…');
          const {data,error}=await sb.auth.signInWithPassword({email,password});
          if(error) throw error;
          const {ok,reason}=await checkAuthorized(data.user);
          if(!ok){ setStatus(reason,'err'); return; }
          const device=await registerLoginDevice();
          if(!device.ok){ setStatus(device.reason,'err'); return; }
          await enterGame(data.user);
          return;
        }
      }catch(err){
        setStatus(err.message||'操作失败，请重试','err');
      }finally{
        $('auth-submit').disabled=false;
      }
    });
  }

  window.AUTH={
    logout: async()=>{
      try{ await sb.auth.signOut(); }catch(e){}
      location.reload();
    }
  };

  document.addEventListener('DOMContentLoaded',()=>{
    wireTabs();
    wireForm();
    boot();
  });
})();
