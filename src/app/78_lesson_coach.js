// [分片→app.js] 结束学习工具会话时的清理：停止朗读、中止 AI 讲解、收起学习面板｜只改分片；改完 npm run build:app
QuizFeatures.define(class LessonCoach {
  endLessonSession() {
    this._lessonSpeech=null;
    this._lessonBatch=null;
    window.AIAssistant?.abort?.();
    if (window.AIAssistant) window.AIAssistant._lastCtx=null;
    if (document.getElementById('ai-screen')?.classList?.contains('open')) window.AIUI?.closePanel?.();
    if (document.getElementById('ai-note-picker-modal')?.classList?.contains('open')) window.AIUI?.closeNotePickerModal?.();
    this._tool?.('study-modal')?.classList?.remove('open');
  }
}, {
  inputs: '_tool',
  state: '_lessonBatch _lessonSpeech'
});
