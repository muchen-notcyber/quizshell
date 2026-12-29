// [分片→app.js] 物理跟手左右滑动切题（边缘橡皮筋回弹、跟手指示胶囊）｜只改分片；改完 npm run build:app
QuizFeatures.define(class Swipe {
  // 12. ⭐ 物理跟手阻尼滑屏切题引擎 (实时手指跟随 + 边缘橡皮筋回弹 + 跟手指示胶囊)
  initSwipeGestures() {
    const getSwipePill = () => {
      let pill = document.getElementById('ur-swipe-pill');
      if (!pill && document.body) {
        pill = document.createElement('div');
        pill.id = 'ur-swipe-pill';
        pill.className = 'ur-swipe-pill';
        pill.setAttribute('aria-hidden', 'true');
        document.body.appendChild(pill);
      }
      return pill;
    };

    let _lastPillState = '';
    const hideSwipePill = () => {
      if (_lastPillState === 'hidden') return;
      _lastPillState = 'hidden';
      const pill = document.getElementById('ur-swipe-pill');
      if (pill) {
        pill.classList.remove('is-show', 'is-ready', 'is-left', 'is-right', 'is-edge');
      }
    };

    const showSwipePill = (dir, ready, atEdge) => {
      const nextState = `${dir}|${ready ? 1 : 0}|${atEdge ? 1 : 0}`;
      if (_lastPillState === nextState) return;
      _lastPillState = nextState;
      const pill = getSwipePill();
      if (!pill) return;
      pill.classList.remove('is-left', 'is-right', 'is-ready', 'is-edge');
      pill.classList.add('is-show', dir === 'prev' ? 'is-left' : 'is-right');
      if (ready && !atEdge) pill.classList.add('is-ready');
      if (atEdge) pill.classList.add('is-edge');
      if (atEdge) {
        pill.textContent = dir === 'prev' ? '已是第 1 题' : '已是最后一题';
      } else {
        pill.textContent = dir === 'prev'
          ? (ready ? '松手 · 上一题' : '← 上一题')
          : (ready ? '松手 · 下一题' : '下一题 →');
      }
    };

    const isBlockedTarget = (target) => {
      if (!target || typeof target.closest !== 'function') return false;
      if (this.swipeEnabled === false || this.hasActiveTextSelection() ||
          document.body.classList.contains('ink-active') || window.visualViewport?.scale > 1.01) return true;
      const tag = (target.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return true;
      return Boolean(target.closest('button, a, img, canvas, .pinned-image-dock, .table-wrap, .ainote-table-wrap, .question-meta-left, .zen-more-dropdown, .dl-splitter'));
    };

    /**
     * 为指定题目容器绑定物理跟手阻尼左右滑屏手势。
     * @param {{hostEl: HTMLElement, getTargetEl: () => HTMLElement, isBlocked: (target: EventTarget) => boolean, canStep: (step: number) => boolean, onStep: (step: number, origin: string) => void}} cfg
     */
    const attachPhysicsSwipe = (cfg) => {
      if (!cfg || !cfg.hostEl) return;
      const isMobilePerf = Boolean(typeof document !== 'undefined' && document.documentElement?.dataset?.perfTier === 'mobile');
      let startX = 0;
      let startY = 0;
      let lastX = 0;
      let display;
      let axisLock = null; // null | 'x' | 'y'
      let active = false;
      let snapTimer = null;
      let dragFrame = null;

      const cancelDragFrame = () => {
        if (dragFrame === null) return;
        cancelAnimationFrame(dragFrame);
        dragFrame = null;
      };

      const clearSnapStyles = (el) => {
        if (!el) return;
        el.style.transition = '';
        el.style.transform = '';
        el.style.opacity = '';
        el.style.willChange = '';
      };

      const onTouchStart = (e) => {
        cancelDragFrame();
        if (e.touches.length !== 1 || cfg.isBlocked(e.target)) {
          if (active) clearSnapStyles(cfg.getTargetEl());
          active = false;
          axisLock = null;
          hideSwipePill();
          return;
        }
        const x = e.touches[0].clientX;
        if (x < 24 || x > window.innerWidth - 24) return;
        display = this.examSession ? this.getExamActiveList()[this.getExamActiveIndex()] : this._practiceDisplay;
        const targetEl = cfg.getTargetEl();
        if (snapTimer) {
          clearTimeout(snapTimer);
          snapTimer = null;
          clearSnapStyles(targetEl);
        }
        active = true;
        axisLock = null;
        startX = lastX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      };

      const paintDrag = () => {
        dragFrame = null;
        const dx = lastX - startX;
        const step = dx < 0 ? 1 : -1;
        const canGo = cfg.canStep(step);
        const visualDx = canGo
          ? Math.max(-130, Math.min(130, dx * 0.78))
          : Math.max(-42, Math.min(42, dx * 0.24));
        const targetEl = cfg.getTargetEl();
        if (targetEl) {
          targetEl.style.transition = 'none';
          if (!isMobilePerf) {
            targetEl.style.willChange = 'transform, opacity';
            targetEl.style.opacity = canGo ? String(Math.max(0.84, 1 - Math.abs(visualDx) / 520)) : '1';
          }
          targetEl.style.transform = `translate3d(${visualDx.toFixed(1)}px, 0, 0)`;
        }
        if (Math.abs(dx) >= 24) {
          showSwipePill(step < 0 ? 'prev' : 'next', Math.abs(dx) >= 52, !canGo);
        } else {
          hideSwipePill();
        }
      };

      const onTouchMove = (e) => {
        if (!active) return;
        if (e.touches.length !== 1) {
          active = false;
          cancelDragFrame();
          hideSwipePill();
          clearSnapStyles(cfg.getTargetEl());
          return;
        }
        const curX = e.touches[0].clientX;
        const curY = e.touches[0].clientY;
        const dx = curX - startX;
        const dy = curY - startY;

        if (axisLock === null) {
          if (Math.abs(dy) > 8 && Math.abs(dx) <= Math.abs(dy) * 1.35) {
            axisLock = 'y';
            active = false;
            return;
          }
          if (Math.abs(dx) >= 10 && Math.abs(dx) > Math.abs(dy) * 1.35) {
            axisLock = 'x';
          } else {
            return;
          }
        }

        if (axisLock !== 'x') return;
        if (!isMobilePerf && e.cancelable) e.preventDefault();

        lastX = curX;
        if (dragFrame === null) dragFrame = requestAnimationFrame(paintDrag);
      };

      const finishSwipe = (e, cancelled) => {
        cancelDragFrame();
        hideSwipePill();
        if (!active) return;
        active = false;
        const targetEl = cfg.getTargetEl();
        if (axisLock !== 'x') {
          axisLock = null;
          return;
        }
        axisLock = null;

        const touch = (e && e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0] : null;
        const endX = touch ? touch.clientX : lastX;
        const dx = endX - startX;
        const step = dx < 0 ? 1 : -1;
        const current = this.examSession ? this.getExamActiveList()[this.getExamActiveIndex()] : this._practiceDisplay;
        const shouldCommit = !cancelled && display === current && !cfg.isBlocked(e.target) &&
          touch && Math.abs(dx) >= 52 && Math.abs(dx) > Math.abs(touch.clientY - startY) * 1.35 && cfg.canStep(step);

        if (shouldCommit) {
          clearSnapStyles(targetEl);
          cfg.onStep(step, dx < 0 ? 'left' : 'right');
        } else if (targetEl && (targetEl.style.willChange || targetEl.style.transform)) {
          targetEl.style.transition = 'transform 240ms cubic-bezier(0.22, 1.2, 0.36, 1), opacity 200ms ease';
          targetEl.style.transform = 'translate3d(0, 0, 0)';
          targetEl.style.opacity = '1';
          snapTimer = setTimeout(() => {
            snapTimer = null;
            clearSnapStyles(targetEl);
          }, 260);
        }
      };

      cfg.hostEl.addEventListener('touchstart', onTouchStart, { passive: true });
      if (isMobilePerf) {
        cfg.hostEl.addEventListener('touchmove', onTouchMove, { passive: true });
      } else {
        cfg.hostEl.addEventListener('touchmove', onTouchMove, { passive: false });
      }
      cfg.hostEl.addEventListener('touchend', (e) => finishSwipe(e, false), { passive: true });
      cfg.hostEl.addEventListener('touchcancel', (e) => finishSwipe(e, true), { passive: true });
    };

    if (this.dom.cardContainer) {
      attachPhysicsSwipe({
        hostEl: this.dom.cardContainer,
        getTargetEl: () => this.dom.cardContainer.querySelector('.card-main-col') || this.dom.cardContainer,
        isBlocked: (target) => (
          document.body.classList.contains('ink-active') ||
          this.isAnyModalOrDrawerOpen() ||
          Boolean(this.dom.onboardingScreen && this.dom.onboardingScreen.classList.contains('onboarding-visible')) ||
          isBlockedTarget(target)
        ),
        canStep: (step) => {
          const t = this.currentIndex + step;
          return t >= 0 && t < this.currentList.length;
        },
        onStep: (step, origin) => {
          this._swipeNavOrigin = origin;
          this.navigate(step);
        }
      });
    }

    // ⏱️ 全真模考滑动切题 (独立手势域，与答题卡/大图/确认弹窗互斥)
    if (this.dom.examCard) {
      attachPhysicsSwipe({
        hostEl: this.dom.examCard,
        getTargetEl: () => this.dom.examCard,
        isBlocked: (target) => (
          Boolean(this.dom.examSheetOverlay && this.dom.examSheetOverlay.classList.contains('open')) ||
          Boolean(this.dom.imageModal && this.dom.imageModal.classList.contains('open')) ||
          Boolean(this.dom.confirmModal && this.dom.confirmModal.classList.contains('open')) ||
          isBlockedTarget(target)
        ),
        canStep: (step) => {
          if (!this.examSession || typeof this.getExamActiveList !== 'function') return false;
          const list = this.getExamActiveList();
          const t = this.getExamActiveIndex() + step;
          return t >= 0 && t < list.length;
        },
        onStep: (step) => this.examNavigate(step)
      });
    }
  }
}, {
  published: '_swipeNavOrigin',
  inputs: '_practiceDisplay currentIndex currentList dom examSession swipeEnabled',
  state: '_swipeNavOrigin',
  elements: 'cardContainer confirmModal examCard examSheetOverlay imageModal onboardingScreen',
  services: 'examNavigate getExamActiveIndex getExamActiveList hasActiveTextSelection isAnyModalOrDrawerOpen' + ' ' +
    'navigate'
});
