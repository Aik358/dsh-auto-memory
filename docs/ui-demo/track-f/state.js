(function (root) {
  'use strict';

  const STORAGE_KEY = 'dsh-auto-memory:ui-demo:track-f:feedback:v1';
  const VALID_CHOICES = ['confirm', 'reject', 'defer'];

  const events = [
    {
      id: 'evt-nav-optimization',
      title: '记忆面板导航优化',
      status: 'active',
      track: '记忆浏览与溯源',
      time: '12月21日 14:38',
      goal: '让用户更快在事件、主线与检查点之间定位，同时保留清楚的当前位置。',
      progress: '已完成 3 轮可用性走查，手动折叠侧栏的方案基本收敛。',
      block: '历史事件中的来源引用格式不一致，仍需补齐后再统一展示。',
      next: '补充键盘与窄屏回归，评审后确认折叠状态是否跨会话保留。',
      points: [
        {
          id: 'evt-nav-p1',
          time: '12月21日 14:32',
          text: '用户 A 在回顾最近一周使用记忆面板的经历时提到，当前导航把事件列表、主线筛选、历史记录和检查点详情放在同一层级，频繁切换时要反复确认自己所在的位置；尤其从一条检查点回到事件、再切换到另一条主线时，右侧内容会刷新，但左侧高亮偶尔保留上一次状态，导致用户以为仍停留在原事件。用户希望保留现有侧栏作为全局定位入口，因为侧栏能同时呈现主线、分支和历史的关系，但在专注阅读长摘要或核对来源时可以手动收起，不应自动隐藏，也不应在下次打开时强制记住隐藏状态。用户原话是：“读长文时我想收起侧栏，看完再自己展开。”结合访谈中的操作演示，试用了两种方案：一种是在侧栏标题右侧增加一个明确的折叠按钮，另一种是在窗口窄于 900 像素时默认压缩为图标栏但仍提供展开入口。参与者更倾向第一种，因为按钮位置固定、状态可见，不必猜测悬浮区域或快捷键；对于窄窗口则接受默认压缩，但必须保留无鼠标操作时的键盘焦点与可访问名称。评审还强调了几项边界：收起只影响布局，不改变当前事件、筛选条件或阅读位置；重新展开后应回到原滚动位置；搜索框和历史入口即使在收起状态也要能从主区域再次打开；移动端不能出现侧栏与详情互相挤压，也不能因为折叠按钮而遮挡主内容。用户还补充说，收起状态需要在视觉上清楚可辨，但不应打断阅读节奏，也不应让搜索、历史或主线筛选失去入口。该反馈将作为导航优化的候选理解，仍需与更多使用记录和历史事件交叉核对，确认它是否只适用于长摘要阅读，还是也适用于日常快速浏览。',
          source: '访谈记录 · 用户 A · 2026-12-18 · 第 12–19 行',
        },
        {
          id: 'evt-nav-p2',
          time: '12月21日 14:38',
          text: '从检查点返回事件时，应将键盘焦点恢复到刚才触发跳转的条目，并同时保留详情区滚动位置。',
          source: null,
        },
      ],
    },
    {
      id: 'evt-source-visibility',
      title: '来源缺失的可见反馈',
      status: 'active',
      track: '记忆浏览与溯源',
      time: '12月21日 14:44',
      goal: '让用户一眼分辨原始来源、摘要和来源缺失，不用猜测内容出处。',
      progress: '已确认“来源缺失”需要作为独立状态显示，不能由排版留白代替。',
      block: '部分历史检查点只有模型摘要，没有可追溯的原始引用。',
      next: '评审缺失态文案，并补齐历史来源后再接入真实事件数据。',
      points: [
        {
          id: 'evt-source-p1',
          time: '12月21日 14:41',
          text: '当检查点找不到可追溯的原始来源时，界面应直接标注“来源缺失”，并说明当前文字只是摘要。',
          source: null,
        },
        {
          id: 'evt-source-p2',
          time: '12月21日 14:44',
          text: '来源有效时保留可展开的引用入口；来源失效时显示失败原因，并允许重新核对，不删除已有反馈。',
          source: '评审记录 · 示例白板 · 来源展示讨论',
        },
      ],
    },
    {
      id: 'evt-feedback-undo',
      title: '反馈撤销与备注恢复',
      status: 'active',
      track: '白板交互与可用性',
      time: '12月21日 14:52',
      goal: '让确认、否定、待定与备注都能安全试选，并在误操作后回到原状态。',
      progress: '已覆盖新增记录、修改选择和连续撤销三种流程。',
      block: '撤销操作与正式记忆写入尚无生产接口约定，本样稿只恢复本地演示状态。',
      next: '在白板流程中复查待定记录的返回路径与保存失败提示。',
      points: [
        {
          id: 'evt-undo-p1',
          time: '12月21日 14:49',
          text: '撤销上一次选择时，应恢复当时的选项、备注和候选版本关联，而不是只清空当前按钮；用户原话是：“撤销以后，我之前的备注也得一起回来。”',
          source: '白板走查 · 交互记录 · 第 2 步',
        },
        {
          id: 'evt-undo-p2',
          time: '12月21日 14:52',
          text: '对同一候选修改选择时，再撤销一次应回到修改前的选择，连续撤销则继续按操作顺序恢复。',
          source: '状态逻辑核对 · 2026-12-21',
        },
      ],
    },
    {
      id: 'evt-checkpoint-search',
      title: '检查点搜索完善',
      status: 'closed',
      track: '白板交互与可用性',
      time: '12月21日 13:55',
      goal: '让用户能从标题、来源和摘要快速找到检查点。',
      progress: '已完成首轮关键词检索验证。',
      block: '历史数据中的来源字段不完整，搜索结果解释仍需补强。',
      next: '待来源数据清洗后再安排下一轮验证。',
      points: [
        {
          id: 'evt-search-p1',
          time: '12月21日 13:55',
          text: '搜索命中后应标出匹配的是标题、摘要还是来源，帮助用户判断结果为什么出现。',
          source: '搜索走查记录 · 2026-12-20',
        },
      ],
    },
    {
      id: 'evt-mobile-layout',
      title: '移动端窄屏布局',
      status: 'closed',
      track: '白板交互与可用性',
      time: '12月21日 13:28',
      goal: '在 560 像素宽度下保持事件四段内容与判断入口都可操作。',
      progress: '已取消常驻侧栏，改用按需打开的导航层。',
      block: '长摘要展开后操作区仍可能移出首屏。',
      next: '本轮样稿不继续调整，评审后再排期。',
      points: [
        {
          id: 'evt-mobile-p1',
          time: '12月21日 13:28',
          text: '窄屏下导航与内容不能互相挤压，长摘要阅读时应让判断区保持可返回的位置。',
          source: '窄屏走查 · 560 像素 · 2026-12-20',
        },
      ],
    },
  ];

  const cards = [
    {
      id: 'card-nav-sidebar-collapse',
      eventId: 'evt-nav-optimization',
      pointId: 'evt-nav-p1',
      statement: '保留现有侧栏，允许用户手动收起。',
      quote: '读长文时我想收起侧栏，看完再自己展开。',
    },
    {
      id: 'card-source-missing',
      eventId: 'evt-source-visibility',
      pointId: 'evt-source-p1',
      statement: '来源缺失时应明确标注“来源缺失”，不能把摘要当作原话。',
      quote: null,
    },
    {
      id: 'card-undo-restore-note',
      eventId: 'evt-feedback-undo',
      pointId: 'evt-undo-p1',
      statement: '撤销后恢复上一版选择、备注与对应候选关联。',
      quote: '撤销以后，我之前的备注也得一起回来。',
    },
  ];

  function emptyState() {
    return { records: [], stack: [] };
  }

  function cloneRecord(record) {
    return {
      id: record.id,
      choice: record.choice,
      note: record.note,
      at: record.at,
    };
  }

  function normalizeChoice(choice) {
    return VALID_CHOICES.indexOf(choice) >= 0 ? choice : null;
  }

  function normalizeRecord(record) {
    if (!record || typeof record !== 'object') return null;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const choice = normalizeChoice(record.choice);
    if (!isKnownCard(id) || !choice) return null;
    const at = Number(record.at);
    return {
      id: id,
      choice: choice,
      note: record.note == null ? '' : String(record.note),
      at: Number.isFinite(at) ? at : 0,
    };
  }

  function prepareState(state) {
    if (!state || typeof state !== 'object') return null;
    if (!Array.isArray(state.records)) state.records = [];
    if (!Array.isArray(state.stack)) state.stack = [];
    return state;
  }

  function normalizeState(raw) {
    const state = emptyState();
    if (!raw || typeof raw !== 'object') return state;

    const records = Array.isArray(raw.records) ? raw.records : [];
    const seen = Object.create(null);
    records.forEach((item) => {
      const record = normalizeRecord(item);
      if (!record || seen[record.id]) return;
      seen[record.id] = true;
      state.records.push(record);
    });

    const stack = Array.isArray(raw.stack) ? raw.stack : [];
    stack.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      if (!isKnownCard(id)) return;
      const previous = item.previous == null ? null : normalizeRecord(item.previous);
      if (item.previous != null && previous?.id !== id) return;
      const index = Number.isInteger(item.index) && item.index >= 0 ? item.index : 0;
      state.stack.push({ id: id, index: index, previous: previous ? cloneRecord(previous) : null });
    });

    return state;
  }

  function getStorage() {
    try {
      return root.localStorage || null;
    } catch (error) {
      return null;
    }
  }

  function isKnownCard(id) {
    return cards.some((card) => card.id === id);
  }

  function load() {
    const storage = getStorage();
    if (!storage) return emptyState();
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return emptyState();
      return normalizeState(JSON.parse(raw));
    } catch (error) {
      return emptyState();
    }
  }

  function save(state) {
    const storage = getStorage();
    const prepared = prepareState(state);
    if (!storage || !prepared) return false;
    try {
      const normalized = normalizeState(prepared);
      storage.setItem(STORAGE_KEY, JSON.stringify(normalized));
      return true;
    } catch (error) {
      return false;
    }
  }

  function reset() {
    const storage = getStorage();
    if (!storage) return false;
    try {
      storage.removeItem(STORAGE_KEY);
      return true;
    } catch (error) {
      return false;
    }
  }

  function decide(state, id, choice, note) {
    const prepared = prepareState(state);
    const cardId = typeof id === 'string' ? id.trim() : '';
    const normalizedChoice = normalizeChoice(choice);
    if (!prepared || !cardId || !normalizedChoice || !isKnownCard(cardId)) return null;

    let index = prepared.records.findIndex(
      (item) => item && typeof item === 'object' && item.id === cardId,
    );
    let previous = null;

    if (index >= 0) {
      const prior = normalizeRecord(prepared.records[index]);
      previous = prior ? cloneRecord(prior) : null;
    } else {
      index = prepared.records.length;
    }

    const record = {
      id: cardId,
      choice: normalizedChoice,
      note: note == null ? '' : String(note),
      at: Date.now(),
    };

    if (index < prepared.records.length) {
      const current = prepared.records[index];
      if (current && typeof current === 'object') {
        Object.assign(current, record);
      } else {
        prepared.records[index] = record;
      }
    } else {
      prepared.records.push(record);
    }

    prepared.stack.push({
      id: cardId,
      index: index,
      previous: previous,
    });

    return cloneRecord(record);
  }

  function undo(state) {
    const prepared = prepareState(state);
    if (!prepared || prepared.stack.length === 0) return null;

    const action = prepared.stack.pop();
    if (!action || typeof action !== 'object') return null;
    const id = typeof action.id === 'string' ? action.id.trim() : '';
    if (!id) return null;

    const index = prepared.records.findIndex(
      (item) => item && typeof item === 'object' && item.id === id,
    );
    const undone = index >= 0 ? normalizeRecord(prepared.records[index]) : null;
    const previous = action.previous == null ? null : normalizeRecord(action.previous);

    if (previous) {
      if (index >= 0) {
        prepared.records[index] = cloneRecord(previous);
      } else {
        const insertAt = Number.isInteger(action.index)
          ? Math.max(0, Math.min(action.index, prepared.records.length))
          : prepared.records.length;
        prepared.records.splice(insertAt, 0, cloneRecord(previous));
      }
    } else if (index >= 0) {
      prepared.records.splice(index, 1);
    }

    return undone ? cloneRecord(undone) : null;
  }

  root.FBoard = { events, cards, load, save, reset, decide, undo };
})(typeof window !== 'undefined' ? window : globalThis);
