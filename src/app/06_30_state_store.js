// [分片→app.js] 练习、题库、模考、同步、生词、界面和统计的独立状态及旧插件访问入口｜只改分片；改完 npm run build:app
const QuizStateStore = (() => {
  const fields = {
    search: [
      'sheetSearchQuery', 'sheetSearchScope', '_searchSeq',
      '_searchDebounceTimer', '_searchIndex', '_searchIndexBankId'
    ],
    speech: [
      'speechRate', 'speaking', 'speakingKey',
      'speakingSource', 'speakingVia', 'speechToken',
      'speechSafetyTimer', 'cachedSpeechVoice', 'vocabCardSpeakWord'
    ],
    bank: [
      '_answerSummaries', '_twinCache',
      'banks', 'currentBankId', 'userAnswersMap', 'userFavoritesMap',
      'userNotesMap', 'userCausesMap', 'wrongCountsMap', 'userFsrsMap',
      'userPlaylistsMap', '_books'
    ],
    practice: [
      '_practiceOptionOrderCache', '_practiceAdvanceTimer', '_twinExpanded',
      '_currentRenderedTwinQKey', '_currentTwinPair', '_wrongCauseCounts',
      'currentChapterId', 'currentSectionId', 'filterMode', 'wrongCountFilter',
      'currentList', 'currentIndex', 'currentPlaylistId', 'multiTempSelection',
      'practiceShuffle', 'optionShuffle', 'practiceAnalysisMode', 'isReciteMode',
      'reciteClozeMode', 'autoNextCorrect', 'reciteRevealedKeys', 'sessionRetriedMap',
      'revealedRecordsMap', 'showAllWrongRecords', 'causeFilterMode'
    ],
    exam: [
      'examPlanConfig', 'stealthExamEnabled', 'stealthExamInterval',
      '_stealthStreak', '_activeStealthQuestion',
      'examConfig', 'examSession', 'examSetupActiveTab', 'examHistoryFilter',
      'examResultListFilter'
    ],
    vocab: [
      'addWordAutoMeaning', 'addWordLookupTimer',
      'userVocabList', 'vocabReciteIndex', 'vocabCardRevealed', 'vocabFilter',
      'vocabActiveTab', 'vocabReciteQueue', 'vocabRecitePos', 'vocabSort',
      'vocabTagFilter', 'vocabTest', 'vocabSelectMode', 'vocabSelected'
    ],
    ui: [
      '_pinnedImgState', 'isDesktopShortcuts', 'customShortcuts',
      '_recordingShortcutAction',
      'currentNoteQuestionId', 'showEnglishTranslation',
      'hideReciteOptionTrans', 'hideRecordsMode', 'fontScales', 'contentFontScale'
    ],
    sync: [
      '_bankSyncMeta'
    ],
    stats: [
      'dailyStatsMap', 'dailyGoal', 'dailyGoalUpdatedAt'
    ]
  };

  // 每个字段只有一份值。旧插件继续读写 app.xxx，新代码直接使用所属领域。
  const aliases = Object.create(null);
  const domains = new Map();
  for (const [domain, keys] of Object.entries(fields)) {
    for (const key of keys) {
      if (aliases[key]) throw new Error('重复的状态字段 ' + key);
      domains.set(key, domain);
      aliases[key] = {
        configurable: true,
        enumerable: true,
        get() { return this.stateStore[domain][key]; },
        set(value) {
          // 兼容 Object.create(app) 产生的预览实例，不能覆盖原实例的字段。
          if (!Object.prototype.hasOwnProperty.call(this, 'stateStore')) attach(this, this.stateStore);
          this.stateStore[domain][key] = value;
        }
      };
    }
  }

  function attach(owner, source) {
    const state = {};
    for (const domain of Object.keys(fields)) {
      // 预览只复制各领域的顶层字段。待写入的学习记录在 stageTransfer 中单独深拷贝。
      state[domain] = { ...source?.[domain] };
    }
    Object.defineProperty(owner, 'stateStore', { value: Object.freeze(state) });
    Object.defineProperties(owner, aliases);
    return state;
  }

  return Object.freeze({ attach, domainOf: key => domains.get(key) });
})();
