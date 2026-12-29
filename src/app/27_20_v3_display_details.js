// [分片→app.js] V3 配对码显示与临时访题返回胶囊；沿用原配对和练习游标流程｜只改分片；改完 npm run build:app
QuizFeatures.define(class V3DisplayDetails {
  renderLanPairCode(box, pin) {
    const value = String(pin || '----').slice(0, 4).padEnd(4, '-');
    if (typeof box.replaceChildren !== 'function') { box.textContent = value; return; }
    const cells = Array.from(value, digit => {
      const cell = document.createElement('span');
      cell.className = 'lan-otp-cell' + (/\d/.test(digit) ? ' is-filled' : '');
      cell.textContent = digit === '-' ? '—' : digit;
      cell.setAttribute('aria-hidden', 'true');
      return cell;
    });
    box.replaceChildren(...cells);
    box.setAttribute('aria-label', /^\d{4}$/.test(value) ? '配对码 ' + value.split('').join(' ') : '配对码未生成');
  }

  syncPracticeReturnPill() {
    const pill = document.getElementById('practice-return-pill');
    if (!pill) return;
    const visit = this._practiceTrail?.at(-1);
    pill.hidden = !visit || Boolean(this.examSession);
    document.getElementById('practice-main')?.classList.toggle('has-return-pill', !pill.hidden);
    if (!visit) return;
    const bank = (this.banks || []).find(item => String(item.id) === String(visit.bankId));
    const prefix = String(visit.bankId) !== String(this.currentBankId) && bank ? this.getBankShortName(bank) + ' · ' : '';
    pill.textContent = `↩ 返回${prefix}第 ${(visit.state?.currentIndex || 0) + 1} 题`;
  }
}, {
  inputs: '_practiceTrail banks currentBankId examSession',
  services: 'getBankShortName'
});
