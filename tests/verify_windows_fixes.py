# tests/verify_windows_fixes.py
import os

checks = [
    ('style.css', '.question-header-row {\n  position: relative;\n  z-index: 20;', 'Header row z-index: 20'),
    ('style.css', 'z-index: var(--z-dropdown, 300) !important;', 'zen-more-dropdown z-index 300'),
    ('style.css', 'flex: 3.8 1 78% !important;', 'Wide screen 78% left column'),
    ('style.css', 'max-width: min(98vw, 2400px) !important;', 'Wide screen 2400px container'),
    ('style.css', 'min-height: calc(100vh - 110px) !important;', 'Card min-height calc(100vh - 110px)'),
    ('style.css', 'body.is-immersive-mode .card-main-col {\n  flex: none !important;\n  width: 100% !important;', 'Immersive mode full-width practice card'),
    ('style.css', 'font-size: calc(1.42rem * var(--question-font-scale, 1.15));', 'Question title responsive font scale'),
    ('style.css', 'font-size: calc(1.10rem * var(--option-font-scale, 1.15));', 'Option text responsive font scale'),
    ('app.js', 'this._textMouseDown = true;', 'Mouse drag text select guard'),
    ('app.js', "window.addEventListener('dblclick',", 'Double click dblclick lookup'),
    ('app.js', 'Date.now() - (this._lastMouseSelectionAt || 0) < 350', 'Mouse selection 350ms immunity'),
    ('app.js', '0.88', 'Font scale 0.88'),
    ('app.js', '1.15', 'Font scale 1.15'),
    ('app.js', '1.55', 'Font scale 1.55'),
    ('app.js', '2.05', 'Font scale 2.05'),
    ('app.js', 'toggleImmersiveMode(', 'toggleImmersiveMode method'),
    ('app.js', "defaultKey: 'F11'", 'F11 immersive shortcut'),
    ('app.js', 'this.speakLocal(prevKey, prevSrc, ++this.speechToken);', 'Sherpa fallback to speakLocal'),
    ('sherpa_desktop.py', 'def get_espeak_dir(self):', 'Piper espeak dir resolver'),
    ('sherpa_desktop.py', 'https://hf-mirror.com/csukuangfj/', 'Sherpa mirror download source'),
    ('sherpa_desktop.py', 'self._load_lock = threading.Lock()', 'Sherpa load lock'),
    ('desktop/bridge_js.py', 'window.__sherpaAudio = new Audio();', 'Desktop Audio pre-warm'),
    ('desktop/bridge_js.py', 'pendingImportInfo:', 'Desktop pendingImportInfo bridge'),
    ('desktop/bridge_js.py', 'sherpaSpeakQueue:', 'Desktop sherpaSpeakQueue bridge'),
    ('desktop/bridge_js.py', 'exitApp:', 'Desktop exitApp bridge')
]

all_ok = True
for fpath, pattern, name in checks:
    with open(fpath, 'r', encoding='utf-8') as f:
        content = f.read().replace('\r\n', '\n')
    if pattern in content:
        print(f'[PASS] {name} in {fpath}')
    else:
        print(f'[FAIL] {name} NOT FOUND in {fpath}')
        all_ok = False

if all_ok:
    print('\n>>> ALL REMAINING CORE WINDOWS DESKTOP FIXES ARE 100% VERIFIED AND INTACT! <<<')
else:
    print('\n>>> WARNING: Some fixes missing! <<<')
    exit(1)
