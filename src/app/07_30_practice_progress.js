// [分片→app.js] 练习范围恢复、进度读取与持久化键，存储由调用方提供｜只改分片；改完 npm run build:app
class PracticeProgress {
  static restore(bank, state) {
    const chapter = state && bank && (bank.chapters || []).find(ch => String(ch.id) === String(state.chapterId));
    const section = chapter && state.sectionId != null && (chapter.sections || []).find(sec => String(sec.id) === String(state.sectionId));
    const range = {};
    range.currentChapterId = chapter ? chapter.id : 'all';
    range.currentSectionId = section ? section.id : null;
    range.currentIndex = state && Number.isInteger(state.index) && state.index >= 0 ? state.index : 0;
    range.filterMode = state && ['wrong', 'favorite'].includes(state.filterMode) ? state.filterMode : 'all';
    range.wrongCountFilter = range.filterMode === 'wrong' && ['1', '2', '3+'].includes(state.wrongCountFilter) ? state.wrongCountFilter : 'all';
    return range;
  }

  static read(cache, storage, bankId) {
    const id = String(bankId);
    if (!cache.has(id)) {
      const saved = storage.read(`progress:${id}`, `quiz_practice_progress_v1_${id}`, {}) || {};
      cache.set(id, { last: saved.last || null, positions: saved.positions || {}, wrongFilters: saved.wrongFilters || {} });
    }
    return cache.get(id);
  }

  static key(scope) {
    return JSON.stringify([String(scope.currentBankId), String(scope.currentChapterId ?? 'all'),
      scope.currentSectionId == null ? null : String(scope.currentSectionId), scope.filterMode,
      scope.filterMode === 'wrong' ? scope.wrongCountFilter || 'all' : null,
      // 末位恒为 false：盲区练习已移除，保留这一位是为了不改变已保存练习位置的键
      scope.currentPlaylistId || null, false]);
  }

  static chapterKey(scope) {
    return JSON.stringify([String(scope.currentChapterId ?? 'all'), scope.currentSectionId == null ? null : String(scope.currentSectionId)]);
  }
}
