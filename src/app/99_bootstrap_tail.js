// [分片→app.js] 启动自引导：禁用右键与调试快捷键、等实例就绪后 bootQuizApp｜只改分片；改完 npm run build:app
// ================= 🛡️ 安全防护与动态解密自洽引导 =================
// 1. 禁用右键菜单与开发者调试快捷键
document.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('keydown', (e) => {
  if (e.key === 'F12' || 
      (e.ctrlKey && e.shiftKey && (e.key === 'I' || e.key === 'i' || e.key === 'J' || e.key === 'j' || e.key === 'C' || e.key === 'c')) ||
      (e.ctrlKey && (e.key === 'U' || e.key === 'u' || e.key === 'S' || e.key === 's'))) {
    e.preventDefault();
    e.stopPropagation();
    return false;
  }
});

// 2. 启动应用：支持原生安全内存注入与异步解密引导
function bootQuizApp() {
  // 若已存在实例、由 shell_bootstrap 统一引导、或 DOM 尚未解析完成，则不抢先实例化
  if (window.app || window.__SHELL_BOOTSTRAP_MANAGED || document.readyState === 'loading') return;
  if (typeof window.QUESTION_BANKS !== 'undefined' && Array.isArray(window.QUESTION_BANKS) && window.QUESTION_BANKS.length > 0) {
    window.app = new QuizApp();
  }
}

document.addEventListener('DOMContentLoaded', bootQuizApp);
window.addEventListener('questions-loaded', bootQuizApp);

let _bootCheckTimer = setInterval(() => {
  if (window.app) {
    clearInterval(_bootCheckTimer);
  } else if (typeof window.QUESTION_BANKS !== 'undefined' && window.QUESTION_BANKS.length > 0) {
    clearInterval(_bootCheckTimer);
    bootQuizApp();
  }
}, 10);
setTimeout(() => clearInterval(_bootCheckTimer), 1500);
