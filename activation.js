// ==========================================================================
// QuizShell · 开源版免激活直通模块
// 开源版不包含任何激活码校验、设备绑定或授权门禁逻辑，直接放行使用。
// ==========================================================================
(function (root) {
  'use strict';

  var api = {
    isGateEnabled: function () { return false; },
    gate: function () { return Promise.resolve(true); },
    getState: function () { return { activated: true, openSource: true }; },
    getDeviceId: function () { return 'oss-local-device'; },
    ensureStableDeviceId: function () { return Promise.resolve('oss-local-device'); },
    getSyncCredential: function () { return null; },
    deriveBankKeyV4: function () { return Promise.resolve(null); }
  };

  root.ShellActivation = api;
})(typeof window !== 'undefined' ? window : globalThis);
