// [分片→app.js] 图片灯箱放大查看、识图题「钉住附图」浮动面板｜只改分片；改完 npm run build:app
QuizFeatures.define(class ImagePreview {
  // 为容器内的图片添加防破图、点击重试与【点击全屏放大查看】机制
  setupImageFallbacks(container) {
    if (!container) return;
    const imgs = container.querySelectorAll('img');
    imgs.forEach(img => {
      // P1-3：视口外图片懒加载 + 异步解码（当前屏内图片不受影响，照常立即加载）
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
      // 避免重复包装
      if (!img.parentElement.classList.contains('img-zoom-container')) {
        const wrap = document.createElement('div');
        wrap.className = 'img-zoom-container';
        wrap.title = '轻触放大查看大图';
        img.parentNode.insertBefore(wrap, img);
        wrap.appendChild(img);

        const hint = document.createElement('span');
        hint.className = 'img-zoom-hint';
        hint.innerHTML = '<svg viewBox="0 0 20 20" fill="currentColor" width="13" height="13"><path fill-rule="evenodd" d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z" clip-rule="evenodd" /><path d="M8 6a.75.75 0 01.75.75v.5h.5a.75.75 0 010 1.5h-.5v.5a.75.75 0 01-1.5 0v-.5h-.5a.75.75 0 010-1.5h.5v-.5A.75.75 0 018 6z"/></svg> 轻触放大';
        wrap.appendChild(hint);

        const pinBtn = document.createElement('button');
        pinBtn.type = 'button';
        pinBtn.className = 'img-pin-btn';
        pinBtn.title = '钉住附图，滚动看选项与解析时附图始终可见';
        pinBtn.innerHTML = '<span>📌 钉住</span>';
        pinBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          this._pinFromImageElement(img, container);
        });
        wrap.appendChild(pinBtn);

        wrap.addEventListener('click', (e) => {
          e.stopPropagation();
          if (img.classList.contains('img-load-failed')) {
            img.classList.remove('img-load-failed');
            img.src = img.src.split('?')[0] + '?t=' + Date.now();
            return;
          }
          const isExamCtx = Boolean(img.closest && img.closest('#exam-screen'));
          if (img.dataset && img.dataset.qzimg && window.ShellImageStore && typeof window.ShellImageStore.getObjectUrl === 'function') {
            const qzKey = img.dataset.qzimg;
            if (!img._qzHydratedKey || String(img.src || '').indexOf('data:image/gif') === 0) {
              window.ShellImageStore.getObjectUrl(qzKey).then(url => {
                if (url) {
                  img.src = url;
                  img._qzHydratedKey = qzKey;
                }
                this.openImageLightbox(url || img.currentSrc || img.src, img.alt || '辅机图示', { imgEl: img, container, isExam: isExamCtx });
              });
              return;
            }
          }
          this.openImageLightbox(img.currentSrc || img.src, img.alt || '辅机图示', { imgEl: img, container, isExam: isExamCtx });
        });
      }

      img.onerror = () => {
        if (!img.dataset.hasRetried) {
          img.dataset.hasRetried = 'true';
          const original = img.src;
          if (original.startsWith('http://')) {
            img.src = original.replace('http://', 'https://');
            return;
          }
        }
        img.classList.add('img-load-failed');
        img.title = '图片加载失败，点击重试';
        if (!this.examSession && !img.parentElement.querySelector('.missing-source')) {
          const b=this.studyElement(img.parentElement,'button','缺图 · 查看来源或报错',e=>{
            e.stopPropagation();this.openRevisionHub(this.getCurrentQuestion());
          });
          b.className='missing-source';
          img.addEventListener('load',()=>b.remove(),{once:true});
        }
      };
    });
  }

  // ================= 🔍 图片全屏高清放大查看器引擎 =================
  initImageLightbox() {
    this.lightboxScale = 1.0;
    this.lightboxTranslateX = 0;
    this.lightboxTranslateY = 0;
    this.lightboxIsDragging = false;
    this.lightboxDragStartX = 0;
    this.lightboxDragStartY = 0;
    this.lightboxInitialTranslateX = 0;
    this.lightboxInitialTranslateY = 0;
    this.lightboxInitialPinchDistance = null;
    this.lightboxInitialPinchScale = 1.0;
    this.lightboxLastTapTime = 0;

    const modal = document.getElementById('image-lightbox-modal');
    const viewport = document.getElementById('image-lightbox-viewport');
    const img = document.getElementById('image-lightbox-img');
    const zoomBadge = document.getElementById('lightbox-zoom-badge');
    const btnIn = document.getElementById('lightbox-zoom-in');
    const btnOut = document.getElementById('lightbox-zoom-out');
    const btnReset = document.getElementById('lightbox-zoom-reset');
    const btnPin = document.getElementById('lightbox-pin-btn');
    const btnClose = document.getElementById('lightbox-close');

    this.dom.imageModal = modal;
    this.dom.imageLightboxImg = img;
    this.dom.imageZoomBadge = zoomBadge;
    this.dom.imageViewport = viewport;

    if (!modal) return;

    // 工具栏缩放、钉住与关闭
    if (btnPin) {
      btnPin.addEventListener('click', (e) => {
        e.stopPropagation();
        const meta = this._lightboxMeta;
        this.closeImageLightbox();
        if (meta && meta.imgEl) {
          this._pinFromImageElement(meta.imgEl, meta.container || null);
        } else if (meta && meta.src) {
          this.pinQuestionImage([{ src: meta.src, alt: meta.alt || '题图大图' }], 0, { isExam: Boolean(meta.isExam) });
        } else if (img && (img.currentSrc || img.src)) {
          this.pinQuestionImage([{ src: img.currentSrc || img.src, alt: img.alt || '题图大图' }], 0, {});
        }
      });
    }
    if (btnIn) {
      btnIn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setLightboxScale(this.lightboxScale + 0.4);
      });
    }
    if (btnOut) {
      btnOut.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setLightboxScale(this.lightboxScale - 0.4);
      });
    }
    if (btnReset) {
      btnReset.addEventListener('click', (e) => {
        e.stopPropagation();
        this.resetLightboxTransform();
      });
    }
    if (btnClose) {
      btnClose.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeImageLightbox();
      });
    }

    // 点击视口背景空白处关闭
    viewport.addEventListener('click', (e) => {
      if (e.target === viewport) {
        this.closeImageLightbox();
      }
    });

    // 鼠标滚轮缩放
    viewport.addEventListener('wheel', (e) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      this.setLightboxScale(this.lightboxScale + delta);
    }, { passive: false });

    // 鼠标拖拽平移
    viewport.addEventListener('mousedown', (e) => {
      if (this.lightboxScale <= 1.05 && e.target !== img) return;
      this.lightboxIsDragging = true;
      this._lightboxDragged = false;
      this.lightboxDragStartX = e.clientX;
      this.lightboxDragStartY = e.clientY;
      this.lightboxInitialTranslateX = this.lightboxTranslateX;
      this.lightboxInitialTranslateY = this.lightboxTranslateY;
      viewport.classList.add('is-dragging');
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.lightboxIsDragging) return;
      const dx = e.clientX - this.lightboxDragStartX;
      const dy = e.clientY - this.lightboxDragStartY;
      if (Math.hypot(dx, dy) > 5) {
        this._lightboxDragged = true;
      }
      this.lightboxTranslateX = this.lightboxInitialTranslateX + dx;
      this.lightboxTranslateY = this.lightboxInitialTranslateY + dy;
      this.updateLightboxTransform(false);
    });

    window.addEventListener('mouseup', () => {
      if (this.lightboxIsDragging) {
        this.lightboxIsDragging = false;
        viewport.classList.remove('is-dragging');
      }
    });

    // 图片点击：单击 / 双击智能放大与还原（拖拽平移后吞掉紧随的 click 防止误放大）
    img.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this._lightboxDragged) {
        this._lightboxDragged = false;
        return;
      }
      const now = Date.now();
      if (now - this.lightboxLastTapTime < 320) {
        if (this._lightboxTapTimer) {
          clearTimeout(this._lightboxTapTimer);
          this._lightboxTapTimer = null;
        }
        // 双击：在 1.0 与 2.5 之间快速切换
        if (this.lightboxScale > 1.2) {
          this.resetLightboxTransform();
        } else {
          this.setLightboxScale(2.5);
        }
        this.lightboxLastTapTime = 0;
      } else {
        this.lightboxLastTapTime = now;
        if (this._lightboxTapTimer) {
          clearTimeout(this._lightboxTapTimer);
          this._lightboxTapTimer = null;
        }
        // 单击：如果在 1.0 状态，点击平滑放大至 1.8x
        this._lightboxTapTimer = setTimeout(() => {
          this._lightboxTapTimer = null;
          if (this.lightboxLastTapTime === now && this.lightboxScale <= 1.05) {
            this.setLightboxScale(1.8);
          }
        }, 330);
      }
    });

    // 移动端触摸手势：双指缩放 (Pinch) 与单指平移
    viewport.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        const p1 = e.touches[0];
        const p2 = e.touches[1];
        this.lightboxInitialPinchDistance = Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY);
        this.lightboxInitialPinchScale = this.lightboxScale;
      } else if (e.touches.length === 1) {
        this.lightboxIsDragging = true;
        this._lightboxDragged = false;
        this.lightboxDragStartX = e.touches[0].clientX;
        this.lightboxDragStartY = e.touches[0].clientY;
        this.lightboxInitialTranslateX = this.lightboxTranslateX;
        this.lightboxInitialTranslateY = this.lightboxTranslateY;
      }
    }, { passive: true });

    viewport.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && this.lightboxInitialPinchDistance) {
        const p1 = e.touches[0];
        const p2 = e.touches[1];
        const curDist = Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY);
        const factor = curDist / this.lightboxInitialPinchDistance;
        this.setLightboxScale(this.lightboxInitialPinchScale * factor, false);
      } else if (e.touches.length === 1 && this.lightboxIsDragging && this.lightboxScale > 1.05) {
        const dx = e.touches[0].clientX - this.lightboxDragStartX;
        const dy = e.touches[0].clientY - this.lightboxDragStartY;
        if (Math.hypot(dx, dy) > 5) {
          this._lightboxDragged = true;
        }
        this.lightboxTranslateX = this.lightboxInitialTranslateX + dx;
        this.lightboxTranslateY = this.lightboxInitialTranslateY + dy;
        this.updateLightboxTransform(false);
      }
    }, { passive: true });

    viewport.addEventListener('touchend', (e) => {
      if (e.touches.length < 2) {
        this.lightboxInitialPinchDistance = null;
      }
      if (e.touches.length === 0) {
        this.lightboxIsDragging = false;
        if (this.lightboxScale < 1.0) {
          this.resetLightboxTransform();
        }
      }
    });
  }

  openImageLightbox(src, alt, meta = null) {
    this.stopSpeaking?.();
    this.cancelPracticeAdvance();
    if (!this.dom.imageModal) return;
    this._lightboxMeta = meta ? Object.assign({ src, alt: alt || '题图大图' }, meta) : { src, alt: alt || '题图大图' };
    this.dom.imageLightboxImg.src = src;
    if (alt) this.dom.imageLightboxImg.alt = alt;
    this.resetLightboxTransform();
    this.dom.imageModal.classList.add('open');
  }

  closeImageLightbox() {
    if (this._lightboxTapTimer) {
      clearTimeout(this._lightboxTapTimer);
      this._lightboxTapTimer = null;
    }
    this._lightboxDragged = false;
    if (!this.dom.imageModal) return;
    this.dom.imageModal.classList.remove('open');
    this.resetLightboxTransform();
  }

  setLightboxScale(scale, animate = true) {
    this.lightboxScale = Math.min(Math.max(scale, 0.6), 5.0);
    if (this.lightboxScale <= 1.05) {
      this.lightboxTranslateX = 0;
      this.lightboxTranslateY = 0;
      if (this.dom.imageViewport) this.dom.imageViewport.classList.remove('is-zoomed');
    } else {
      if (this.dom.imageViewport) this.dom.imageViewport.classList.add('is-zoomed');
    }
    this.updateLightboxTransform(animate);
    // 放大超过图片原生分辨率后改用最近邻渲染，真题线稿的文字与线条保持锐利不发糊
    const lbImg = this.dom.imageLightboxImg;
    if (lbImg && lbImg.naturalWidth) {
      const rect = lbImg.getBoundingClientRect();
      const fitWidth = rect.width / (this.lightboxScale || 1);
      const dpr = window.devicePixelRatio || 1;
      const deviceFactor = (fitWidth * this.lightboxScale * dpr) / lbImg.naturalWidth;
      lbImg.classList.toggle('pixelated', this.lightboxScale > 1.05 && deviceFactor > 1.5);
    }
    if (this.dom.imageZoomBadge) {
      this.dom.imageZoomBadge.textContent = `${Math.round(this.lightboxScale * 100)}%`;
    }
  }

  resetLightboxTransform() {
    this.lightboxScale = 1.0;
    this.lightboxTranslateX = 0;
    this.lightboxTranslateY = 0;
    if (this.dom.imageViewport) {
      this.dom.imageViewport.classList.remove('is-zoomed');
    }
    this.updateLightboxTransform(true);
    if (this.dom.imageZoomBadge) {
      this.dom.imageZoomBadge.textContent = '100%';
    }
  }

  updateLightboxTransform(animate = true) {
    if (!this.dom.imageLightboxImg) return;
    this.dom.imageLightboxImg.style.transition = animate ? 'transform 0.18s cubic-bezier(0.2, 0, 0, 1)' : 'none';
    this.dom.imageLightboxImg.style.transform = `translate3d(${this.lightboxTranslateX}px, ${this.lightboxTranslateY}px, 0) scale(${this.lightboxScale})`;
  }

  // ================= 📌 识图题“钉住附图”交互引擎 =================
  /**
   * 收集与点击图片同属一题的所有有效题图，并对未水合的 ShellImageStore 原图进行按需解码。
   */
  _collectQuestionImageItems(targetImg, fallbackContainer = null) {
    const isExam = Boolean(
      (targetImg && targetImg.closest && targetImg.closest('#exam-screen')) ||
      (fallbackContainer && fallbackContainer.id && fallbackContainer.id.indexOf('exam') === 0) ||
      (this.examSession && this.examSession.view && this.examSession.view !== 'result' && this.dom.examScreen && this.dom.examScreen.classList && this.dom.examScreen.classList.contains('open'))
    );
    const roots = isExam
      ? [this.dom.examQuestionTitle, this.dom.examOptionsList].filter(Boolean)
      : [this.dom.questionTitle, this.dom.optionsList, this.dom.analysisContentInner].filter(Boolean);
    if (!roots.length && fallbackContainer) roots.push(fallbackContainer);

    const imgs = [];
    const seen = new Set();
    roots.forEach(root => {
      if (!root || typeof root.querySelectorAll !== 'function') return;
      root.querySelectorAll('img').forEach(im => {
        if (!im || seen.has(im)) return;
        if (im.classList && im.classList.contains('img-load-failed')) return;
        seen.add(im);
        imgs.push(im);
      });
    });
    if (targetImg && !seen.has(targetImg)) imgs.unshift(targetImg);

    const items = imgs.map((im, idx) => ({
      src: im.currentSrc || im.src || '',
      alt: im.alt || `题目附图 ${idx + 1}`,
      qzKey: (im.dataset && im.dataset.qzimg) ? String(im.dataset.qzimg) : '',
      imgEl: im
    }));
    const hitIdx = Math.max(0, imgs.indexOf(targetImg));
    return { isExam, items, hitIdx };
  }

  async _resolvePinnedItemSrc(item) {
    if (!item) return '';
    if (
      item.qzKey &&
      (!item.src || item.src.indexOf('data:image/gif') === 0) &&
      window.ShellImageStore &&
      typeof window.ShellImageStore.getObjectUrl === 'function'
    ) {
      try {
        const url = await window.ShellImageStore.getObjectUrl(item.qzKey);
        if (url) {
          item.src = url;
          if (item.imgEl) {
            item.imgEl.src = url;
            item.imgEl._qzHydratedKey = item.qzKey;
          }
        }
      } catch (_) {}
    }
    return item.src || '';
  }

  async _pinFromImageElement(targetImg, fallbackContainer = null) {
    if (!targetImg) return;
    const { isExam, items, hitIdx } = this._collectQuestionImageItems(targetImg, fallbackContainer);
    if (!items.length) return;
    const owner=this._practiceDisplay,session=this.examSession;
    await this._resolvePinnedItemSrc(items[hitIdx]);
    if (owner!==this._practiceDisplay || session!==this.examSession || targetImg.isConnected===false) return;
    let qKey = null;
    if (isExam && this.examSession) {
      const eq = typeof this.getExamActiveQuestion === 'function' ? this.getExamActiveQuestion() : null;
      qKey = eq ? `exam_${this.examSession.bankId || this.currentBankId}_${eq.id}` : null;
    } else {
      const pq = typeof this.getCurrentQuestion === 'function' ? this.getCurrentQuestion() : null;
      qKey = pq ? `${this.currentBankId}_${pq.id}` : null;
    }
    this.pinQuestionImage(items, hitIdx, { isExam, qKey });
  }

  initPinnedImageDock() {
    if (!this._pinnedImgState) {
      this._pinnedImgState = {
        open: false, qKey: null, isExam: false, items: [], index: 0,
        scale: 1, tx: 0, ty: 0, mode: 'dock', sizeLevel: 1, dockHeight: 0, floatPos: null
      };
    }
    const dock = document.getElementById('pinned-image-dock');
    const header = document.getElementById('pinned-image-header');
    const viewport = document.getElementById('pinned-image-viewport');
    const img = document.getElementById('pinned-image-img');
    const resizeHandle = document.getElementById('pinned-image-resize-handle');

    this.dom.pinnedImageDock = dock;
    this.dom.pinnedImageHeader = header;
    this.dom.pinnedImageViewport = viewport;
    this.dom.pinnedImageImg = img;
    this.dom.pinnedImgZoomBadge = document.getElementById('pinned-img-zoom-badge');
    this.dom.pinnedImgNavGroup = document.getElementById('pinned-img-nav-group');
    this.dom.pinnedImgCounter = document.getElementById('pinned-img-counter');
    this.dom.pinnedImgModeBtn = document.getElementById('pinned-img-mode-btn');
    this.dom.pinnedImgSizeBtn = document.getElementById('pinned-img-size-btn');

    if (!dock) return;

    const bindClick = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    };
    bindClick('pinned-img-zoom-out', () => this.setPinnedImageScale(this._pinnedImgState.scale - 0.35));
    bindClick('pinned-img-zoom-reset', () => this.resetPinnedImageTransform());
    bindClick('pinned-img-zoom-in', () => this.setPinnedImageScale(this._pinnedImgState.scale + 0.35));
    bindClick('pinned-img-size-btn', () => this.cyclePinnedImageSize());
    bindClick('pinned-img-mode-btn', () => this.togglePinnedImageMode());
    bindClick('pinned-img-prev', () => this.switchPinnedImage(-1));
    bindClick('pinned-img-next', () => this.switchPinnedImage(1));
    bindClick('pinned-img-close-btn', () => this.unpinQuestionImage());
    bindClick('pinned-img-lightbox-btn', () => {
      const st = this._pinnedImgState;
      const cur = st.items[st.index];
      if (cur && cur.src) {
        this.openImageLightbox(cur.src, cur.alt || '题目附图', { imgEl: cur.imgEl || null, isExam: st.isExam });
      }
    });

    if (viewport && img) {
      let dragging = false;
      let dragged = false;
      let startX = 0, startY = 0, initTx = 0, initTy = 0;
      let pinchDist = null, pinchScale = 1;
      let lastTap = 0;

      viewport.addEventListener('wheel', (e) => {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.22 : -0.22;
        this.setPinnedImageScale(this._pinnedImgState.scale + delta);
      }, { passive: false });

      viewport.addEventListener('mousedown', (e) => {
        if (this._pinnedImgState.scale <= 1.05 && e.target !== img) return;
        dragging = true;
        dragged = false;
        startX = e.clientX;
        startY = e.clientY;
        initTx = this._pinnedImgState.tx;
        initTy = this._pinnedImgState.ty;
        if (viewport.classList) viewport.classList.add('is-dragging');
        e.preventDefault();
      });

      window.addEventListener('mousemove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.hypot(dx, dy) > 4) dragged = true;
        this._pinnedImgState.tx = initTx + dx;
        this._pinnedImgState.ty = initTy + dy;
        this._applyPinnedImageTransform(false);
      });

      window.addEventListener('mouseup', () => {
        if (dragging) {
          dragging = false;
          if (viewport.classList) viewport.classList.remove('is-dragging');
        }
      });

      img.addEventListener('click', (e) => {
        e.stopPropagation();
        if (dragged) { dragged = false; return; }
        const now = Date.now();
        if (now - lastTap < 320) {
          lastTap = 0;
          if (this._pinnedImgState.scale > 1.2) this.resetPinnedImageTransform();
          else this.setPinnedImageScale(2.2);
        } else {
          lastTap = now;
        }
      });

      viewport.addEventListener('touchstart', (e) => {
        if (e.touches.length === 2) {
          const p1 = e.touches[0], p2 = e.touches[1];
          pinchDist = Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY);
          pinchScale = this._pinnedImgState.scale;
        } else if (e.touches.length === 1 && this._pinnedImgState.scale > 1.05) {
          dragging = true;
          dragged = false;
          startX = e.touches[0].clientX;
          startY = e.touches[0].clientY;
          initTx = this._pinnedImgState.tx;
          initTy = this._pinnedImgState.ty;
        }
      }, { passive: true });

      viewport.addEventListener('touchmove', (e) => {
        if (e.touches.length === 2 && pinchDist) {
          const p1 = e.touches[0], p2 = e.touches[1];
          const curDist = Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY);
          this.setPinnedImageScale(pinchScale * (curDist / pinchDist), false);
        } else if (e.touches.length === 1 && dragging && this._pinnedImgState.scale > 1.05) {
          const dx = e.touches[0].clientX - startX;
          const dy = e.touches[0].clientY - startY;
          if (Math.hypot(dx, dy) > 4) dragged = true;
          this._pinnedImgState.tx = initTx + dx;
          this._pinnedImgState.ty = initTy + dy;
          this._applyPinnedImageTransform(false);
        }
      }, { passive: true });

      viewport.addEventListener('touchend', (e) => {
        if (e.touches.length < 2) pinchDist = null;
        if (e.touches.length === 0) dragging = false;
      });
    }

    // 浮窗模式顶栏拖拽定位
    if (header) {
      let winDrag = false, sx = 0, sy = 0, initL = 0, initT = 0;
      header.addEventListener('pointerdown', (e) => {
        if (this._pinnedImgState.mode !== 'floating') return;
        if (e.target && e.target.closest && e.target.closest('button')) return;
        const rect = dock.getBoundingClientRect ? dock.getBoundingClientRect() : null;
        if (!rect) return;
        winDrag = true;
        sx = e.clientX;
        sy = e.clientY;
        initL = rect.left;
        initT = rect.top;
        e.preventDefault();
      });
      window.addEventListener('pointermove', (e) => {
        if (!winDrag) return;
        const winW = window.innerWidth || 1024;
        const winH = window.innerHeight || 768;
        const w = dock.offsetWidth || 420;
        const h = dock.offsetHeight || 300;
        const nextL = Math.max(8, Math.min(winW - w - 8, initL + (e.clientX - sx)));
        const nextT = Math.max(8, Math.min(winH - h - 8, initT + (e.clientY - sy)));
        this._pinnedImgState.floatPos = { left: nextL, top: nextT };
        dock.style.left = `${nextL}px`;
        dock.style.top = `${nextT}px`;
        dock.style.right = 'auto';
        dock.style.bottom = 'auto';
      });
      window.addEventListener('pointerup', () => { winDrag = false; });
    }

    // 底部拖拽手柄调节停靠/浮窗高度
    if (resizeHandle) {
      let resizing = false, rStartY = 0, rStartH = 0;
      resizeHandle.addEventListener('pointerdown', (e) => {
        resizing = true;
        rStartY = e.clientY;
        rStartH = dock.offsetHeight || 240;
        e.preventDefault();
        e.stopPropagation();
      });
      window.addEventListener('pointermove', (e) => {
        if (!resizing) return;
        const winH = window.innerHeight || 800;
        const minH = 140;
        const maxH = Math.round(winH * 0.72);
        const nextH = Math.max(minH, Math.min(maxH, rStartH + (e.clientY - rStartY)));
        this._pinnedImgState.dockHeight = nextH;
        this._updatePinnedDockLayout();
      });
      window.addEventListener('pointerup', () => { resizing = false; });
    }
  }

  pinQuestionImage(items, activeIndex = 0, opts = {}) {
    this.stopSpeaking?.();
    const dock = this.dom && this.dom.pinnedImageDock;
    const img = this.dom && this.dom.pinnedImageImg;
    if (!dock || !img) return false;
    const list = (Array.isArray(items) ? items : []).filter(it => it && it.src);
    if (!list.length) return false;

    const idx = Math.max(0, Math.min(list.length - 1, Number(activeIndex) || 0));
    const winW = (typeof window !== 'undefined' && Number(window.innerWidth)) ? Number(window.innerWidth) : 390;
    const tablet=document.body?.matches?.('.is-tablet-edition,[data-platform="tablet"]');
    const defaultMode = winW >= 960 && !tablet ? 'floating' : 'dock';
    const st = this._pinnedImgState || (this._pinnedImgState = {});
    const isExam = Boolean(opts.isExam);
    const qKey = opts.qKey || (isExam && this.examSession
      ? `exam_${this.examSession.bankId || this.currentBankId}_${(this.getExamActiveQuestion() || {}).id || ''}`
      : `${this.currentBankId}_${(this.getCurrentQuestion() || {}).id || ''}`);

    st.open = true;
    st.qKey = qKey;
    st.isExam = isExam;
    st.items = list;
    st.index = idx;
    st.mode = opts.mode || (st.mode || defaultMode);
    if (winW < 760 && st.mode === 'floating') st.mode = 'dock';
    st.scale = 1.0;
    st.tx = 0;
    st.ty = 0;
    if (st.sizeLevel == null) st.sizeLevel = 1;

    const cur = list[idx];
    img.src = cur.src;
    img.alt = cur.alt || '钉住的题目附图';
    dock.style.display = 'flex';
    if (dock.classList) dock.classList.add('open');

    this._updatePinnedDockLayout();
    this._applyPinnedImageTransform(false);
    return true;
  }

  unpinQuestionImage() {
    const st = this._pinnedImgState;
    if (st) {
      st.open = false;
      st.qKey = null;
      st.items = [];
      st.index = 0;
      st.scale = 1.0;
      st.tx = 0;
      st.ty = 0;
    }
    const dock = this.dom && this.dom.pinnedImageDock;
    if (dock) {
      if (dock.classList) dock.classList.remove('open', 'is-floating', 'is-exam-pinned');
      dock.style.display = 'none';
    }
    if (typeof document !== 'undefined') {
      if (document.body && document.body.classList) {
        document.body.classList.remove('has-pinned-image', 'has-exam-pinned-image');
      }
      if (document.documentElement && document.documentElement.style && typeof document.documentElement.style.setProperty === 'function') {
        document.documentElement.style.setProperty('--pinned-dock-h', '0px');
      }
    }
  }

  syncPinnedImageForQuestion(qKey, isExam = false) {
    const st = this._pinnedImgState;
    if (!st || !st.open) return;
    if (st.qKey !== qKey || Boolean(st.isExam) !== Boolean(isExam)) {
      this.unpinQuestionImage();
    }
  }

  setPinnedImageScale(scale, animate = true) {
    const st = this._pinnedImgState;
    if (!st || !st.open) return;
    st.scale = Math.min(Math.max(Number(scale) || 1, 0.7), 5.0);
    if (st.scale <= 1.05) {
      st.tx = 0;
      st.ty = 0;
      if (this.dom.pinnedImageViewport && this.dom.pinnedImageViewport.classList) {
        this.dom.pinnedImageViewport.classList.remove('is-zoomed');
      }
    } else if (this.dom.pinnedImageViewport && this.dom.pinnedImageViewport.classList) {
      this.dom.pinnedImageViewport.classList.add('is-zoomed');
    }
    this._applyPinnedImageTransform(animate);
    const img = this.dom.pinnedImageImg;
    if (img && img.naturalWidth && typeof img.getBoundingClientRect === 'function') {
      const rect = img.getBoundingClientRect();
      const fitW = rect.width / (st.scale || 1);
      const dpr = (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
      const factor = (fitW * st.scale * dpr) / img.naturalWidth;
      if (img.classList) img.classList.toggle('pixelated', st.scale > 1.05 && factor > 1.5);
    }
    if (this.dom.pinnedImgZoomBadge) {
      this.dom.pinnedImgZoomBadge.textContent = `${Math.round(st.scale * 100)}%`;
    }
  }

  resetPinnedImageTransform() {
    if (!this._pinnedImgState) return;
    this._pinnedImgState.scale = 1.0;
    this._pinnedImgState.tx = 0;
    this._pinnedImgState.ty = 0;
    if (this.dom.pinnedImageViewport && this.dom.pinnedImageViewport.classList) {
      this.dom.pinnedImageViewport.classList.remove('is-zoomed');
    }
    this._applyPinnedImageTransform(true);
    if (this.dom.pinnedImgZoomBadge) {
      this.dom.pinnedImgZoomBadge.textContent = '100%';
    }
  }

  _applyPinnedImageTransform(animate = true) {
    const img = this.dom && this.dom.pinnedImageImg;
    const st = this._pinnedImgState;
    if (!img || !st || !img.style) return;
    img.style.transition = animate ? 'transform 0.16s cubic-bezier(0.2, 0, 0, 1)' : 'none';
    img.style.transform = `translate3d(${st.tx || 0}px, ${st.ty || 0}px, 0) scale(${st.scale || 1})`;
  }

  togglePinnedImageMode(forceMode) {
    const st = this._pinnedImgState;
    if (!st || !st.open) return;
    const next = (forceMode === 'dock' || forceMode === 'floating')
      ? forceMode
      : (st.mode === 'floating' ? 'dock' : 'floating');
    st.mode = next;
    if (next === 'dock') {
      const dock = this.dom.pinnedImageDock;
      if (dock && dock.style) {
        dock.style.left = '';
        dock.style.top = '';
        dock.style.right = '';
        dock.style.bottom = '';
      }
    }
    this._updatePinnedDockLayout();
  }

  cyclePinnedImageSize() {
    const st = this._pinnedImgState;
    if (!st || !st.open) return;
    st.dockHeight = 0;
    st.sizeLevel = ((Number(st.sizeLevel) || 0) + 1) % 3;
    this._updatePinnedDockLayout();
  }

  async switchPinnedImage(delta) {
    const st = this._pinnedImgState;
    if (!st || !st.open || !st.items || st.items.length <= 1) return;
    const len = st.items.length;
    st.index = ((st.index + delta) % len + len) % len;
    const item = st.items[st.index];
    await this._resolvePinnedItemSrc(item);
    if (this.dom.pinnedImageImg && item) {
      this.dom.pinnedImageImg.src = item.src;
      this.dom.pinnedImageImg.alt = item.alt || `题目附图 ${st.index + 1}`;
    }
    this.resetPinnedImageTransform();
    this._updatePinnedDockLayout();
  }

  _updatePinnedDockLayout() {
    const st = this._pinnedImgState;
    const dock = this.dom && this.dom.pinnedImageDock;
    if (!st || !st.open || !dock) return;

    const isFloating = st.mode === 'floating';
    if (dock.classList) {
      dock.classList.toggle('is-floating', isFloating);
      dock.classList.toggle('is-exam-pinned', Boolean(st.isExam));
    }

    const winH = (typeof window !== 'undefined' && Number(window.innerHeight)) ? Number(window.innerHeight) : 760;
    const presetRatios = [0.27, 0.37, 0.50];
    const targetH = st.dockHeight > 0
      ? st.dockHeight
      : Math.max(170, Math.round(winH * (presetRatios[st.sizeLevel] || 0.37)));

    if (dock.style) {
      dock.style.height = `${targetH}px`;
      if (isFloating && st.floatPos) {
        dock.style.left = `${st.floatPos.left}px`;
        dock.style.top = `${st.floatPos.top}px`;
        dock.style.right = 'auto';
        dock.style.bottom = 'auto';
      } else if (!isFloating) {
        dock.style.left = '';
        dock.style.top = '';
        dock.style.right = '';
        dock.style.bottom = '';
      }
    }

    if (this.dom.pinnedImgNavGroup) {
      this.dom.pinnedImgNavGroup.style.display = st.items.length > 1 ? 'inline-flex' : 'none';
    }
    if (this.dom.pinnedImgCounter) {
      this.dom.pinnedImgCounter.textContent = `${st.index + 1}/${Math.max(1, st.items.length)}`;
    }
    if (this.dom.pinnedImgModeBtn) {
      this.dom.pinnedImgModeBtn.textContent = isFloating ? '吸顶' : '浮窗';
    }
    if (this.dom.pinnedImgZoomBadge) {
      this.dom.pinnedImgZoomBadge.textContent = `${Math.round((st.scale || 1) * 100)}%`;
    }
    if (this.dom.pinnedImgSizeBtn) {
      const sizeLabels = ['紧凑', '标准', '加高'];
      this.dom.pinnedImgSizeBtn.textContent = st.dockHeight > 0 ? '高度' : (sizeLabels[st.sizeLevel] || '标准');
    }

    if (typeof document !== 'undefined') {
      if (document.body && document.body.classList) {
        document.body.classList.toggle('has-pinned-image', !isFloating && !st.isExam);
        document.body.classList.toggle('has-exam-pinned-image', !isFloating && Boolean(st.isExam));
      }
      if (document.documentElement && document.documentElement.style && typeof document.documentElement.style.setProperty === 'function') {
        document.documentElement.style.setProperty('--pinned-dock-h', isFloating ? '0px' : `${targetH}px`);
      }
    }
  }
}, {
  inputs: '_practiceDisplay currentBankId dom examSession',
  state: '_lightboxDragged _lightboxMeta _lightboxTapTimer _pinnedImgState lightboxDragStartX' + ' ' +
    'lightboxDragStartY lightboxInitialPinchDistance lightboxInitialPinchScale lightboxInitialTranslateX' + ' ' +
    'lightboxInitialTranslateY lightboxIsDragging lightboxLastTapTime lightboxScale lightboxTranslateX' + ' ' +
    'lightboxTranslateY',
  elements: 'analysisContentInner examOptionsList examQuestionTitle examScreen imageLightboxImg imageModal' + ' ' +
    'imageViewport imageZoomBadge optionsList pinnedImageDock pinnedImageHeader pinnedImageImg' + ' ' +
    'pinnedImageViewport pinnedImgCounter pinnedImgModeBtn pinnedImgNavGroup pinnedImgSizeBtn' + ' ' +
    'pinnedImgZoomBadge questionTitle',
  services: 'cancelPracticeAdvance getCurrentQuestion getExamActiveQuestion openRevisionHub stopSpeaking' + ' ' +
    'studyElement'
});
