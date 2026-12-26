// [分片→ui_refine.js] 精修层开头：$ 工具函数与「重做/更多」图标注入｜只改分片；改完 npm run build:ui
/* ==========================================================================
   刷题壳专属：手机端刷题页交互精修（ui_refine.js）
   --------------------------------------------------------------------------
   壳专属文件，不随 lianti 同步。只通过 DOM 观察挂接，不改 app.js 任何逻辑：
     §2  手机端把「生词本」移到页眉右侧读数区
     §3  题目工具按钮图标换成 ⋯
     §4.3 作答后把正确答案回填进题干空位
     §5  作答后给选项列表打 .ur-answered 标记（用于淡化无关选项）
     §6  答错且结果横幅在视野外时，浮出“回答错误 · 查看解析”胶囊（点击才滚动，
         尊重“答完题禁止自动下滑”的既有要求）
     §7  底栏“重做”图标换成不带表针的逆时针箭头
   ========================================================================== */
(function () {
  'use strict';

  var MOBILE_MQ = window.matchMedia('(max-width: 600px)');

  /** 安全获取元素。 */
  function $(id) { return document.getElementById(id); }

  /* ---------------- 图标：注入“重做”与“更多”专用符号 ---------------- */

  /** 向全局 SVG sprite 注入不带表针的逆时针重做图标 #i-redo-ccw 与清晰的 #i-more-dots。 */
  function injectIcons() {
    var anySymbol = document.querySelector('svg symbol');
    if (!anySymbol || !anySymbol.parentNode) return;
    var ns = 'http://www.w3.org/2000/svg';

    if (!$('i-fast-forward')) {
      var ff = document.createElementNS(ns, 'symbol');
      ff.setAttribute('id', 'i-fast-forward');
      ff.setAttribute('viewBox', '0 0 24 24');
      ['M13 19l9-7-9-7v14z', 'M2 19l9-7-9-7v14z'].forEach(function (d) {
        var p = document.createElementNS(ns, 'path');
        p.setAttribute('d', d);
        ff.appendChild(p);
      });
      anySymbol.parentNode.appendChild(ff);
    }

    if (!$('i-shuffle')) {
      var sh = document.createElementNS(ns, 'symbol');
      sh.setAttribute('id', 'i-shuffle');
      sh.setAttribute('viewBox', '0 0 24 24');
      ['M16 3h5v5', 'M4 20L21 3', 'M21 16v5h-5', 'M15 15l6 6', 'M4 4l5 5'].forEach(function (d) {
        var p = document.createElementNS(ns, 'path');
        p.setAttribute('d', d);
        sh.appendChild(p);
      });
      anySymbol.parentNode.appendChild(sh);
    }

    if (!$('i-slash-check')) {
      var sc = document.createElementNS(ns, 'symbol');
      sc.setAttribute('id', 'i-slash-check');
      sc.setAttribute('viewBox', '0 0 24 24');
      ['M20 6L9 17l-5-5'].forEach(function (d) {
        var p = document.createElementNS(ns, 'path');
        p.setAttribute('d', d);
        sc.appendChild(p);
      });
      anySymbol.parentNode.appendChild(sc);
    }

    var extraSymbols = {
      'i-arrow-right': ['M5 12h14', 'M12 5l7 7-7 7'],
      'i-play': ['M6 4l14 8-14 8z'],
      'i-edit': ['M12 20h9', 'M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z'],
      'i-trophy': ['M6 9H4.5a2.5 2.5 0 0 1 0-5H6', 'M18 9h1.5a2.5 2.5 0 0 0 0-5H18', 'M4 22h16', 'M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22', 'M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22', 'M18 2H6v7a6 6 0 0 0 12 0V2z'],
      'i-sliders': ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6']
    };
    Object.keys(extraSymbols).forEach(function (id) {
      if ($(id)) return;
      var s = document.createElementNS(ns, 'symbol');
      s.setAttribute('id', id);
      s.setAttribute('viewBox', '0 0 24 24');
      extraSymbols[id].forEach(function (d) {
        var p = document.createElementNS(ns, 'path');
        p.setAttribute('d', d);
        s.appendChild(p);
      });
      anySymbol.parentNode.appendChild(s);
    });
  }

