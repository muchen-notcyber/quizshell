// [分片→app.js] 英语朗读语速档位读取与切换｜只改分片；改完 npm run build:app
QuizFeatures.define(class SpeechRate {
  // ================= 🔊 英语发音 (原生 TTS / Web Speech API) =================
  // 双引擎朗读：优先安卓原生 TTS，浏览器降级 Web Speech API。
  // 具备播放状态跟踪（按钮可切换停止）、三档语速、语音列表预热、原生朗读结束回调与看门狗收尾。

  // 语速档位：value 同时用于原生 setSpeechRate 与 Web Speech 的 rate
  // 「慢速」为最慢跟读档；「高考」为默认：贴合中国高考英语听力的播音语速
  getSpeechRateSteps() {
    return [
      { value: 0.5, label: '慢速' },
      { value: 0.65, label: '精听' },
      { value: 0.85, label: '高考' },
      { value: 1.0, label: '强化' }
    ];
  }

  loadSpeechRate() {
    const saved = parseFloat(safeStorage.get('quiz_speech_rate_v1'));
    const step = this.getSpeechRateSteps().find(s => Math.abs(s.value - saved) < 0.01);
    return step ? step.value : 0.85;
  }

  setSpeechRate(value) {
    const step = this.getSpeechRateSteps().find(s => Math.abs(s.value - value) < 0.01);
    if (!step) return;
    this.speechRate = step.value;
    safeStorage.set('quiz_speech_rate_v1', String(step.value));
    this.syncSpeechRateButtons();
    // 正在朗读时立即以新语速重读，所见即所得
    if (this.speaking && this.speakingKey) {
      const text = this.speakingKey;
      const source = this.speakingSource;
      this.stopSpeaking();
      this.speakEnglish(text, source);
    }
  }

  syncSpeechRateButtons() {
    document.querySelectorAll('[data-speech-rate]').forEach(btn => {
      const rate = parseFloat(btn.dataset.speechRate);
      const active = !isNaN(rate) && Math.abs(rate - this.speechRate) < 0.01;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      if (active) {
        const group = btn.closest('.v3-rate-seg');
        const buttons = group ? [...group.querySelectorAll('[data-speech-rate]')] : [];
        group?.style.setProperty('--rate-index', String(buttons.indexOf(btn)));
      }
    });
    const rhythm = document.querySelector('.speech-rhythm');
    const durations = [1.15, .88, .65, .46];
    const index = this.getSpeechRateSteps().findIndex(step => step.value === this.speechRate);
    rhythm?.style.setProperty('--rhythm-duration', (durations[index] || .65) + 's');
    const rateLabel = document.getElementById('speech-rhythm-rate');
    if (rateLabel) rateLabel.textContent = this.speechRate + 'x';
  }
}, {
  inputs: 'speaking speakingKey speakingSource',
  state: 'speechRate',
  services: 'speakEnglish stopSpeaking'
});
