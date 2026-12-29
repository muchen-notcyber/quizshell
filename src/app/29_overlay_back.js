// [分片→app.js] handleBackAction：返回键与全面屏返回手势按浮层栈统一分发｜只改分片；改完 npm run build:app
QuizFeatures.define(class OverlayBack {
  // 返回键 / 全面屏返回手势统一处理分发中心（由 OverlayStack 按视觉 z-index 与 LIFO 顺序消费顶层浮层）
  handleBackAction() {
    this.clearAutoAdvanceTimers();
    const stackResult = this.$back();
    if (stackResult === 'blocked') return false;
    if (stackResult === 'handled') return true;
    if (document.body.classList.contains('is-immersive-mode')) {
      this.toggleImmersiveMode(false);
      return true;
    }
    if (this._practiceTrail?.length && !this.examSession &&
        this.getPracticeRangeKey() === this._renderedPracticeRangeKey) {
      this.returnToPractice();
      return true;
    }
    if (this._visitBusy) return true;
    // 21. 错题本或收藏本 → 返回全部题目模式
    if (this.filterMode !== 'all') {
      this.setFilter('all');
      this.showToast('已返回全部题目模式');
      return true;
    }
    // 22. 特定小节 → 返回对应大章全部题目
    if (this.currentSectionId != null) {
      this.clearStealthState();
      this.currentSectionId = null;
      this.applyScopeAndRender(false, { freshScope: true });
      this.showToast('已返回当前大章全部题目');
      return true;
    }
    // 没有可消费的弹窗或子模式，返回 false 让原生层处理双击退出提示
    return false;
  }
}, {
  inputs: '_practiceTrail _renderedPracticeRangeKey _visitBusy examSession filterMode',
  state: 'currentSectionId',
  services: '$back applyScopeAndRender clearAutoAdvanceTimers clearStealthState getPracticeRangeKey' + ' ' +
    'returnToPractice setFilter showToast toggleImmersiveMode'
});
