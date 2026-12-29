// [分片→app.js] 启动前一次性装配并公开插件入口｜只改分片；改完 npm run build:app
QuizFeatures.define(AnswerRules);
QuizFeatures.install(QuizApp);
window.QuizApp = QuizApp;
