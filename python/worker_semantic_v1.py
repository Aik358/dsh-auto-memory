#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""M7-3 semantic sidecar worker (docs/M7-ALGORITHM-DECISION.md D4).

Extends the tested M7-0/M7-1 fake worker (python/worker_v1.py) WITHOUT
touching its protocol semantics: same JSONL framing, same validators, same
index_sync rejection matrix, same atomic derived-corpus persistence. Adds:

  - after a successful index_sync commit: chunk (m7_chunk_pre_v1) + embed
    (frozen provider) every record and persist versioned vectors with an
    identity block under <dsh-home>/memory/semantic/ (atomic replace)
  - on startup: reuse persisted vectors only when the identity block
    matches the running embedding config; any mismatch = stale = refuse to
    serve until the next commit rebuilds (fail closed, never mix)
  - on context_push: dense top-8 shadow candidates appended to a bounded
    semantic/candidates-shadow.jsonl. NO new wire frames in M7-3: the
    frozen client correlates only acks/activations, so unsolicited
    candidate_result frames would regress it; the frame type stays reserved.

Embedding backend is selected by an optional JSON config file passed via
the DSH_M7_EMBEDDING_CONFIG environment variable (no CLI change, no JS
change): {"provider":"bge-m3-pre-v1"|"hash-pre-v1", "modelDir":...,
"modelRevision":..., "dimension":1024, "torchThreads":16}.
Without the env var the worker degrades to fake-worker behavior (protocol
alive, embedding not ready) - never crashes, never changes ack semantics.
"""

import argparse
import hashlib
import json
import os
import sys
import time
import unicodedata

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import worker_v1 as base  # noqa: E402  (tested M7-0/M7-1 protocol layer)
import m7_embedding_v1 as emb  # noqa: E402
try:  # M7 activation feature v2 (round-1 shadow wiring)
    import m7_activation_features_v2 as featv2  # noqa: E402
except Exception as _featv2_import_exc:  # pragma: no cover
    featv2 = None
    _FEATV2_IMPORT_ERROR = str(_featv2_import_exc)[:160]
else:
    _FEATV2_IMPORT_ERROR = ''

EMBEDDING_CONFIG_ENV = 'DSH_M7_EMBEDDING_CONFIG'
SHADOW_LOG_MAX = 256
SHADOW_TOP_K = 8

# ★#458（2026-11-02）：**可在长驻进程内热生效**的配置键。
#
# 缺陷：worker 在 __init__ 里把 activationEmitMode 快照成冻结值（:175-177），此后再不重读
#   ⇒ 设置页把 shadow 切 active 后，本进程生命周期内**发射门仍是旧值**；而面板读数直接读磁盘
#   ⇒ 「UI 显示新值、worker 用旧值」，用户看不出问题。
#
# 修法（两层，缺一不可）：
#   ① **本文件**：长驻进程在每帧处理前比对配置文件 (mtime, size)，变了就重读并应用**热安全子集**；
#   ② **JS 侧 sidecar 漂移检测**：worker 在 health 里回 configDrift，JS 见到即换代重启
#      （重启路径覆盖 provider/modelDir 这类**不可热更**的键）。
#   任一层单独存在都是半修：只有①，不可热更的键会静默不生效；只有②，每次改都要付一次重启代价。
HOT_RELOADABLE_CONFIG_KEYS = frozenset([
    'activationEmitMode', 'activationPolicy', 'search', 'lexicalStopwords'])
# 这些键一旦变化，**必须**换进程（模型/向量空间变了，热更会静默用旧模型算新向量）。
RESTART_REQUIRED_CONFIG_KEYS = frozenset([
    'provider', 'modelDir', 'onnxFile', 'dimension', 'modelRevision',
    'gpu', 'torchThreads', 'managedPythonVenv'])
EMIT_MODES = ('shadow', 'canary-explicit', 'active')


def canonical_workspace_key(key):
    """Byte-twin of lib/evidence-store-pre.js canonicalWorkspaceKey:
    path.resolve + backslash->slash + lowercase."""
    canonical = os.path.abspath(str(key == None and '' or key)).replace('\\', '/')
    return canonical.lower() if os.name == 'nt' else canonical


def wsref_of(workspace_key):
    """Byte-twin of evidence-store-pre.js workspaceRefOf. JS owns identity;
    this is a deterministic reproduction of its published pure function so
    the worker can apply the workspace/scope/miv triple filter required by
    the M7-7.5 hardening audit (P1: isolation must be explicit, never an
    artifact of differing miv values)."""
    canon = canonical_workspace_key(workspace_key)
    return 'wsr_' + hashlib.sha256(
        ('evidence-wsref-pre-v1\u0000' + canon).encode('utf-8')).hexdigest()[:32]


def _tokenize(text, stopwords=frozenset()):
    """lexical_pre_v2 parity tokenizer: NFKC + CJK 2-gram + ascii tokens."""
    t = unicodedata.normalize('NFKC', str(text)).lower()
    out = []
    for run in __import__('re').findall(r'[\u4e00-\u9fff]+|[a-z0-9_./-]+', t):
        if run[:1] >= '\u4e00':
            grams = [run[i:i + 2] for i in range(len(run) - 1)] or [run]
            out.extend(g for g in grams if g not in stopwords)
        elif run not in stopwords and len(run) > 1:
            out.append(run)
    return out


class LexicalBM25:
    """BM25 k1=1.2 b=0.75, JS-parity formula (D6 lexical arm)."""

    def __init__(self, docs_tokens):
        self.N = len(docs_tokens)
        self.doc_len = [len(d) for d in docs_tokens]
        self.avgdl = (sum(self.doc_len) / self.N) if self.N else 1.0
        self.tf, self.df = [], {}
        for d in docs_tokens:
            counts = {}
            for tok in d:
                counts[tok] = counts.get(tok, 0) + 1
            self.tf.append(counts)
            for tok in counts:
                self.df[tok] = self.df.get(tok, 0) + 1

    def score(self, query_tokens, idx):
        dl = self.doc_len[idx] or 1
        counts = self.tf[idx]
        k1, b = 1.2, 0.75
        s = 0.0
        for tok in set(query_tokens):
            if tok not in counts:
                continue
            tf = counts[tok]
            df = self.df[tok]
            idf = __import__('math').log(1.0 + (self.N - df + 0.5) / (df + 0.5))
            s += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * dl / self.avgdl))
        return s

# ---- M7-6 activation policy (default: shadow calibration only) ----
ACTIVATION_POLICY_VERSION = 'm7_semantic_threshold_pre_v1'
DEFAULT_ACTIVATION_POLICY = {
    # ⚠️ H 批（2026-09-30）：本策略块整体属**校准期**工件，仅供调参实验，不可接入正式用户线。
    #    其 'mode' 的 active 值**已不再是发射开关**（v1 车道发射权已退休）。
    #    正式用户线投递看 activationEmitMode（fv2 emit bridge），与这里无关。
    'mode': 'shadow',            # 退休后恒为 shadow（active 不再放行任何帧）
    'tOn': 0.62, 'tOff': 0.52,   # dual threshold, T_on > T_off (hysteresis)
    'cooldownObs': 3,            # observations to skip after an emission
    'maxCandidates': 8,
    'ttlSteps': 3,
    # semantic score blend (all features recorded separately in the log);
    # correction is NEGATIVE (audit H4): a corrected memory must not gain
    # activation score, and corrected candidates are hard-dropped pre-rank.
    'w': {'top': 0.6, 'margin': 0.15, 'evidence': 0.1, 'recency': 0.15,
          'toolFail': 0.05},
    'levelBands': [[0.75, 'excerpt'], [0.0, 'hint']],
}
# ---- M7-7.5 search policy (D6 weighted hybrid, frozen) ----
DEFAULT_SEARCH_POLICY = {
    'mode': 'hybrid',            # 'hybrid' = D6 fusion; 'dense' = dense only
    'wDense': 0.7,               # D6: dense 0.7 + lexical 0.3
}


class SessionSemanticState:
    """Per (sessionId, workspaceKey, scope); never a scope-less global."""

    def __init__(self):
        self.obs = 0
        self.arming = 'suppressed'   # suppressed | prefetched | armed
        self.lastScore = 0.0
        self.lastEmitObs = -10 ** 9
        self.lastFeatures = None


def _vec_file(ws_ref, scope):
    key = hashlib.sha256((ws_ref + '|' + scope).encode('utf-8')).hexdigest()[:16]
    return 'vectors-' + key + '.json'


class SemanticWorker(base.Worker):
    def __init__(self, expect_epoch, dsh_home, embedding_config):
        super().__init__(expect_epoch, dsh_home)
        self.embedding_config = _with_model_revision_fingerprint(embedding_config or {})
        # ★#458：把**启动快照**原样留一份。reload_hot_config 用它做漂移比对，
        #   避免「每次保存都把未变的键也当成变了」。
        self._startup_embedding_config = json.loads(base.dumps(self.embedding_config))
        self._configDrift = {}
        self.embedder = None
        self.vectors = {}        # (wsRef, scope) -> {'identity':..., 'chunks':[...], 'vectors':[...]}
        self.embedding_error = ''
        self.session_states = {}  # (sid, wsKey, scope) -> SessionSemanticState
        act = self.embedding_config.get('activationPolicy') or {}
        self.activation_policy = dict(DEFAULT_ACTIVATION_POLICY)
        self.activation_policy.update(act if isinstance(act, dict) else {})
        srch = self.embedding_config.get('search') or {}
        self.search_policy = dict(DEFAULT_SEARCH_POLICY)
        self.search_policy.update(srch if isinstance(srch, dict) else {})
        # ---- fv2 → wire 发射门(2026-08-26 闭环接线) ----
        # 'shadow'(默认)=只记 shadow 行零发射;'canary-explicit'=仅 explicit 车道
        # 的 emit 决策发 activation_request 帧;'active' 预留。非法值回退 shadow
        # (fail closed)。此开关属 JS/用户运营面,不进策略工件——阈值权威仍在
        # activation_policy_v2.json(append-only),发射节流依赖 M6 收件箱的
        # 硬校验+cooldown+TTL+latest-wins,worker 侧不重复限速。
        _em = str(self.embedding_config.get('activationEmitMode') or 'shadow')
        self.activation_emit_mode = _em if _em in (
            'shadow', 'canary-explicit', 'active') else 'shadow'
        self._stopwords = frozenset(
            self.embedding_config.get('lexicalStopwords') or [])
        self._lex_cache = None      # (wsRef, scope, miv) -> LexicalBM25
        # ---- M7 activation feature v2 (round-1 shadow wiring) ----
        self._fv2 = None
        self._fv2_invalid = ''
        if _FEATV2_IMPORT_ERROR:
            self._fv2_invalid = 'import-error: ' + _FEATV2_IMPORT_ERROR
        else:
            pol_dir = os.environ.get('DSH_M7_ACTIVATION_POLICY_DIR') or                 os.path.join(os.path.dirname(os.path.abspath(__file__)),
                             'policies')
            try:
                self._fv2 = featv2.load_and_verify_policy(
                    os.path.join(pol_dir, 'recall_intent_lr_v1.json'),
                    os.path.join(pol_dir,
                                 'activation_policy_v2.json'))
            except Exception as exc:  # fail closed, retrieval unaffected
                self._fv2_invalid = str(exc)[:200]
                base.diag('featuresV2-policy-invalid: ' + self._fv2_invalid)
        self._fv2_rep = {}          # (sid,topicKey) -> decayed counters
        self._fv2_rows = 0
        if self.embedding_config.get('provider'):
            self._init_embedding()

    # ---------- embedding lifecycle ----------

    def _init_embedding(self):
        try:
            self.embedder = emb.load_embedder(self.embedding_config)
            self._load_vectors_from_disk()
        except Exception as exc:  # noqa: BLE001 - protocol must survive
            self.embedding_error = str(exc)[:200]
            self.embedder = None
            base.diag('embedding-init-failed: ' + self.embedding_error)

    def _semantic_dir(self):
        return os.path.join(self.dsh_home, 'memory', 'semantic')

    def _load_vectors_from_disk(self):
        if not self.dsh_home:
            return
        d = self._semantic_dir()
        if not os.path.isdir(d):
            return
        identity = emb.identity_block(self.embedder.provider,
                                      self.embedding_config)
        for fn in os.listdir(d):
            if not (fn.startswith('vectors-') and fn.endswith('.json')):
                continue
            try:
                with open(os.path.join(d, fn), encoding='utf-8') as f:
                    payload = json.load(f)
            except (OSError, ValueError):
                continue
            if not isinstance(payload, dict):
                continue
            key = (payload.get('workspaceRef'), payload.get('scope'))
            if not isinstance(key[0], str) or key[1] not in ('Workspace', 'User'):
                continue
            block = payload.get('identity') or {}
            # stale check: identity mismatch -> ignore persisted vectors,
            # they will be rebuilt by the next index_sync commit
            usable = all(block.get(k) == identity.get(k) for k in identity)
            self.vectors[key] = {
                'identity': block,
                'memoryIndexVersion': payload.get('memoryIndexVersion'),
                'chunks': payload.get('chunks') or [],
                'vectors': payload.get('vectors') or [],
                'stale': (not usable),
            }
            if self.vectors[key]['stale']:
                base.diag('vectors stale for %s (identity=%s version=%s)'
                          % (key, not usable,
                             payload.get('memoryIndexVersion')))

    # ---------- ★#458 config hot reload ----------

    def apply_hot_config(self, cfg):
        """把**热安全子集**从 cfg 应用到活对象上；返回实际生效的键列表。

        只碰 HOT_RELOADABLE_CONFIG_KEYS 里的键。其它键（provider/modelDir/...）即使变了
        也**不在这里改** —— 那是换进程的事，热改会让向量空间与 embedder 不一致。
        """
        applied = []
        if not isinstance(cfg, dict):
            return applied
        if 'activationEmitMode' in cfg:
            em = str(cfg.get('activationEmitMode') or 'shadow')
            self.activation_emit_mode = em if em in EMIT_MODES else 'shadow'
            applied.append('activationEmitMode')
        if 'activationPolicy' in cfg:
            act = cfg.get('activationPolicy') or {}
            pol = dict(DEFAULT_ACTIVATION_POLICY)
            pol.update(act if isinstance(act, dict) else {})
            self.activation_policy = pol
            applied.append('activationPolicy')
        if 'search' in cfg:
            srch = cfg.get('search') or {}
            sp = dict(DEFAULT_SEARCH_POLICY)
            sp.update(srch if isinstance(srch, dict) else {})
            self.search_policy = sp
            applied.append('search')
        if 'lexicalStopwords' in cfg:
            self._stopwords = frozenset(cfg.get('lexicalStopwords') or [])
            self._lex_cache = None          # 停用词变了，BM25 缓存必须失效
            applied.append('lexicalStopwords')
        return applied

    def reload_hot_config(self, check_interval=0.0):
        """重读磁盘配置；热安全键就地生效，需要重启的键只记账（由 JS 侧换代）。

        ★#458：本方法是「长驻进程不重启也能吃到新配置」的唯一入口。
        调用点见 handle_frame（每帧前调用，带轻量节流）。
        """
        now = time.time()
        if check_interval > 0 and (now - getattr(self, '_cfgCheckedAt', 0)) < check_interval:
            return None
        self._cfgCheckedAt = now
        try:
            disk = load_embedding_config_from_env(self.dsh_home)
        except Exception as exc:  # fail closed: 读不到就保持现状，绝不清空配置
            base.diag('config-reload-failed: ' + str(exc)[:200])
            return None
        drift = config_drift(self._startup_embedding_config, disk)
        self._configDrift = drift
        if drift['hot']:
            applied = self.apply_hot_config(disk)
            # 热更后磁盘值即新的比对基准（否则同一处改动会被反复应用并反复记账）
            for k in applied:
                self._startup_embedding_config[k] = disk.get(k)
            base.diag('config-hot-reload: ' + ','.join(applied))
        return drift

    def embedding_view(self):
        if not self.embedding_config.get('provider'):
            return {'enabled': False, 'ready': False,
                    'reason': 'no-embedding-config'}
        if self.embedder is None:
            return {'enabled': True, 'ready': False,
                    'error': self.embedding_error or 'init-failed'}
        ready = sum(1 for v in self.vectors.values() if not v['stale'])
        return {
            'enabled': True, 'ready': ready > 0, 'entries': len(self.vectors),
            'staleEntries': sum(1 for v in self.vectors.values() if v['stale']),
            'chunks': sum(len(v['chunks']) for v in self.vectors.values()
                          if not v['stale']),
            'provider': self.embedder.provider,
            'policyVersion': emb.CHUNK_POLICY_VERSION,
            'configHash': emb.identity_block(self.embedder.provider,
                                             self.embedding_config)['configHash'],
        }

    # ---------- vector build after commit ----------

    def _chunk_texts_for(self, text):
        """provider-aware chunking: real tokenizer ids vs deterministic
        char-paragraph packing for the offline hash provider."""
        if hasattr(self.embedder, 'chunk_and_encode'):
            id_chunks, _vecs = self.embedder.chunk_and_encode(text)
            texts = [self.embedder.tokenizer.decode(ids, skip_special_tokens=True)
                     for ids in id_chunks]
            return texts
        # hash provider: pack whole paragraphs up to 2048 chars per chunk;
        # an oversized paragraph is hard-split into 2048-char windows
        paras = [p for p in text.split('\n') if p.strip()]
        chunks, cur = [], ''
        for p in paras:
            if len(p) > 2048:
                if cur:
                    chunks.append(cur)
                    cur = ''
                chunks.extend(p[i:i + 2048] for i in range(0, len(p), 2048))
                continue
            if cur and len(cur) + len(p) + 1 <= 2048:
                cur = cur + '\n' + p
            else:
                if cur:
                    chunks.append(cur)
                cur = p
        if cur:
            chunks.append(cur)
        return chunks or ['']

    def _reuse_index(self, ws_ref, scope):
        """★#501：上一版 chunkId → 向量 的字典（只取**同一 scope、同一 identity** 的那份）。

        为什么不跨 identity 复用：provider/dtype/dimension/chunkPolicyVersion/configHash
        任一不同 ⇒ 向量空间不同，复用等于混入另一个空间的数值。identity 不匹配时
        _load_vectors_from_disk 已把 entry 标 stale，这里再兜一道。
        """
        entry = self.vectors.get((ws_ref, scope))
        if not entry:
            return {}
        # chunkId embeds recordDigest; reuse across miv changes is safe as long as identity matches
        # (cross-restart _load_vectors_from_disk marks miv-only mismatch stale, which must not kill reuse).
        if self.embedder is None:
            return {}
        try:
            cur = emb.identity_block(self.embedder.provider, self.embedding_config)
        except Exception:
            return {}
        if entry.get('identity') != cur:
            return {}
        out = {}
        chunks = entry.get('chunks') or []
        vecs = entry.get('vectors') or []
        for i, ch in enumerate(chunks):
            if i >= len(vecs):
                break
            cid = ch.get('chunkId')
            if cid and vecs[i] is not None:
                out[cid] = vecs[i]
        return out

    def build_vectors(self, ws_ref, scope):
        entry = self.derived[(ws_ref, scope)]
        real = hasattr(self.embedder, 'encode_ids')  # tokenizer-id path
        chunk_rows, encode_items = [], []
        for rec in entry['records']:
            if real:
                # audit fix P0: real provider embeds TOKEN IDS from the model
                # tokenizer directly (chunk_record_token_ids -> build_doc_ids
                # -> encode_ids); never decode->re-encode drift, and
                # encode_texts exists on both providers but the id path is
                # the canonical one for corpus building.
                id_chunks = emb.chunk_record_token_ids(self.embedder.tokenizer,
                                                       rec.get('text') or '')
                texts = [self.embedder.tokenizer.decode(ids, skip_special_tokens=True)
                         for ids in id_chunks]
                for ordinal, (ids, ctext) in enumerate(zip(id_chunks, texts)):
                    chunk_rows.append({
                        'chunkId': emb.chunk_id_for(rec['memoryId'],
                                                    rec['recordDigest'], ordinal),
                        'memoryId': rec['memoryId'],
                        'anchorId': rec['anchorId'],
                        'scope': rec['scope'],
                        'workspaceRef': rec['workspaceRef'],
                        'sourceRef': rec['sourceRef'],
                        'sourceEpoch': rec['sourceEpoch'],
                        'sourceVersion': rec['sourceVersion'],
                        'fileDigest': rec['fileDigest'],
                        'recordDigest': rec['recordDigest'],
                        'chunkOrdinal': ordinal,
                        'chunkCount': len(texts),
                        'occurredAt': rec.get('occurredAt'),
                        'excerpt': (ctext[:160] + '…') if len(ctext) > 160 else ctext,
                    })
                    encode_items.append(self.embedder.build_doc_ids(ids))
            else:
                texts = self._chunk_texts_for(rec.get('text') or '')
                for ordinal, ctext in enumerate(texts):
                    chunk_rows.append({
                        'chunkId': emb.chunk_id_for(rec['memoryId'],
                                                    rec['recordDigest'], ordinal),
                        'memoryId': rec['memoryId'],
                        'anchorId': rec['anchorId'],
                        'scope': rec['scope'],
                        'workspaceRef': rec['workspaceRef'],
                        'sourceRef': rec['sourceRef'],
                        'sourceEpoch': rec['sourceEpoch'],
                        'sourceVersion': rec['sourceVersion'],
                        'fileDigest': rec['fileDigest'],
                        'recordDigest': rec['recordDigest'],
                        'chunkOrdinal': ordinal,
                        'chunkCount': len(texts),
                        'occurredAt': rec.get('occurredAt'),
                        'excerpt': (ctext[:160] + '…') if len(ctext) > 160 else ctext,
                    })
                    encode_items.append(ctext)
        # ★#501（2026-11-02）：**按 chunkId 复用**上一版向量，而不是每次全量重算。
        #
        # 缺陷（作者实测）：语料只要变一行，该 scope 全部 chunk 重新过模型；
        #   42–49 块一次 17–20 秒、16 线程满载。而语料变化 95% 以上是「追加一条」——
        #   理论增量只有 1 块。
        #
        # 为什么 chunkId 是可用的稳定键（不变量已在，只是没被用来做缓存）：
        #   chunk_id_for(memoryId, recordDigest, ordinal) 里 recordDigest 只覆盖**记录正文字节**
        #   ⇒ 同一 chunkId ⇒ 同一条记录正文 ⇒ 同一 tokenizer 输入 ⇒ 同一模型输入 ⇒ 同一向量。
        #
        # 失效边界沿用既有 identity 比对（provider / dtype / dimension /
        #   chunkPolicyVersion / configHash）—— identity 不匹配时 _load_vectors_from_disk
        #   早已把 entry 标 stale，那条路径直接全量重建，不会走到复用。
        #
        # 错位防护：slots 与 chunk_rows **同序等长**（命中项也占位），encode 完按槽位回填；
        #   末尾 len(vectors) != len(chunk_rows) or any(v is None) ⇒ 整体退回全量重算。
        reuse_index = self._reuse_index(ws_ref, scope)
        slots, pending_idx = [], []
        for row, item in zip(chunk_rows, encode_items):
            prev = reuse_index.get(row['chunkId'])
            if prev is not None:
                slots.append(prev)
            else:
                slots.append(None)
                pending_idx.append(len(slots) - 1)
        reused = len(chunk_rows) - len(pending_idx)
        if pending_idx:
            if real:
                fresh = self.embedder.encode_ids([encode_items[i] for i in pending_idx])
            else:
                fresh = self.embedder.encode_texts([encode_items[i] for i in pending_idx])
            if len(fresh) != len(pending_idx):
                # 编码器返回条数不符 ⇒ 复用假设不成立，整体退回全量（宁可慢，不可错位）
                base.diag('incremental-reuse-fallback: encode count mismatch (%d/%d)'
                          % (len(fresh), len(pending_idx)))
                slots = None
        if slots is not None:
            for pos, i in enumerate(pending_idx):
                slots[i] = fresh[pos]
            vectors = slots
        if slots is None or len(vectors) != len(chunk_rows) or any(v is None for v in vectors):
            base.diag('incremental-reuse-fallback: slot integrity failed, rebuilding all')
            if real:
                vectors = self.embedder.encode_ids(encode_items)
            else:
                vectors = self.embedder.encode_texts(encode_items)
            reused = 0
        identity = emb.identity_block(self.embedder.provider,
                                      self.embedding_config)
        payload = {
            'schemaVersion': 1,
            'namespace': base.NAMESPACE,
            'policyVersion': 'semantic_vectors_pre_v1',
            'identity': identity,
            'workspaceRef': ws_ref,
            'scope': scope,
            'memoryIndexVersion': entry['memoryIndexVersion'],
            'chunks': chunk_rows,
            'vectors': vectors,
        }
        persisted = self._atomic_write_json(_vec_file(ws_ref, scope), payload)
        self.vectors[(ws_ref, scope)] = {
            'identity': identity,
            'memoryIndexVersion': entry['memoryIndexVersion'],
            'chunks': chunk_rows,
            'vectors': vectors,
            'stale': False,
        }
        self._last_reuse = {'built': len(chunk_rows) - reused, 'reused': reused}
        if reused:
            base.diag('incremental-reuse: scope=%s built=%d reused=%d'
                      % (scope, len(chunk_rows) - reused, reused))
        return persisted, len(chunk_rows)
    def _atomic_write_json(self, filename, payload):
        if not self.dsh_home:
            return False
        d = self._semantic_dir()
        try:
            os.makedirs(d, exist_ok=True)
            fd, tmp = base.tempfile.mkstemp(dir=d, prefix='.tmp-vec-',
                                            suffix='.json')
            with os.fdopen(fd, 'wb') as fh:
                fh.write((base.dumps(payload) + '\n').encode('utf-8'))
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, os.path.join(d, filename))
            return True
        except OSError as exc:
            base.diag('vector-persist-failed: ' + str(exc))
            return False

    # ---------- dense shadow search ----------

    def _cosine(self, a, b):
        num = sum(x * y for x, y in zip(a, b))
        return num  # vectors are stored L2-normalized

    def dense_search(self, query_text, workspace_key, scope, miv,
                     top_k=SHADOW_TOP_K):
        """Hard triple filter (M7-7.5 audit P1): workspaceRef + scope + miv
        must ALL match the request; isolation never relies on miv differing.
        workspaceRef is reproduced from the request's workspaceKey via the
        JS-published pure function (see wsref_of)."""
        if self.embedder is None:
            return []
        ws_ref = wsref_of(workspace_key)
        try:
            if hasattr(self.embedder, 'encode_query'):
                qv = self.embedder.encode_query(query_text)
            else:
                qv = self.embedder.encode_texts([query_text])[0]
        except Exception as exc:  # noqa: BLE001
            base.diag('query-encode-failed: ' + str(exc))
            return []
        scored = []
        entry = self.vectors.get((ws_ref, scope))
        if entry is not None and not entry['stale'] \
                and entry['memoryIndexVersion'] == miv:
            for i, chunk in enumerate(entry['chunks']):
                vec = entry['vectors'][i]
                s = self._cosine(qv, vec)
                scored.append((s, chunk))
        scored.sort(key=lambda t: (-t[0], t[1]['memoryId'], t[1]['chunkOrdinal']))
        # aggregate to parent memory: top chunk score wins (frozen D2)
        seen, out = set(), []
        for s, chunk in scored:
            if chunk['memoryId'] in seen:
                continue
            seen.add(chunk['memoryId'])
            out.append({'score': round(s, 6), **{k: chunk[k] for k in (
                'chunkId', 'memoryId', 'anchorId', 'scope', 'workspaceRef',
                'sourceRef', 'sourceEpoch', 'sourceVersion', 'fileDigest',
                'recordDigest', 'chunkOrdinal', 'occurredAt', 'excerpt')}})
            if len(out) >= top_k:
                break
        return out

    def _lexical_scores(self, ws_ref, scope, miv, query_text, memory_ids):
        """D6 lexical arm over full authorized record text (from the derived
        corpus the worker already holds); BM25 k1=1.2 b=0.75."""
        key = (ws_ref, scope, miv)
        if self._lex_cache is None or self._lex_cache[0] != key:
            entry = self.derived.get((ws_ref, scope))
            texts = [(r['memoryId'], r.get('text') or '')
                     for r in (entry['records'] if entry else [])]
            self._lex_cache = (key, LexicalBM25(
                [_tokenize(t, self._stopwords) for _, t in texts]))
        bm = self._lex_cache[1]
        qt = _tokenize(query_text, self._stopwords)
        return {mid: bm.score(qt, i) for i, (mid, _) in enumerate(
            [(r['memoryId'], '') for r in
             self.derived.get((ws_ref, scope), {}).get('records', [])])}

    @staticmethod
    def _minmax(vals):
        lo, hi = min(vals), max(vals)
        return [0.0] * len(vals) if hi <= lo else \
            [(v - lo) / (hi - lo) for v in vals]

    def hybrid_rank(self, candidates, query_text, workspace_key, scope, miv):
        """D6 frozen fusion: fused = 0.7*minmax(dense) + 0.3*minmax(lexical).
        Single-candidate sets pass through unfused. Returns re-ranked list;
        each candidate gains denseScore/lexicalScore/fusedScore."""
        if self.search_policy['mode'] != 'hybrid' or len(candidates) < 2:
            for c in candidates:
                c['denseScore'] = c['lexicalScore'] = c['fusedScore'] = c['score']
            return candidates
        ws_ref = wsref_of(workspace_key)
        lex_all = self._lexical_scores(ws_ref, scope, miv, query_text,
                                       [c['memoryId'] for c in candidates])
        dense_norm = self._minmax([c['score'] for c in candidates])
        lex_norm = self._minmax([lex_all.get(c['memoryId'], 0.0)
                                 for c in candidates])
        w = float(self.search_policy['wDense'])
        for c, dn, ln in zip(candidates, dense_norm, lex_norm):
            c['denseScore'] = round(float(dn), 6)
            c['lexicalScore'] = round(float(ln), 6)
            c['fusedScore'] = round(w * dn + (1 - w) * ln, 6)
        candidates.sort(key=lambda c: (-c['fusedScore'], c['memoryId'],
                                       c['chunkOrdinal']))
        return candidates

    def _append_shadow(self, row):
        if not self.dsh_home:
            return
        d = self._semantic_dir()
        try:
            os.makedirs(d, exist_ok=True)
            path = os.path.join(d, 'candidates-shadow.jsonl')
            lines = []
            if os.path.isfile(path):
                with open(path, encoding='utf-8') as f:
                    lines = [l for l in f.read().splitlines() if l.strip()]
            lines.append(base.dumps(row))
            lines = lines[-SHADOW_LOG_MAX:]
            fd, tmp = base.tempfile.mkstemp(dir=d, prefix='.tmp-shadow-',
                                            suffix='.jsonl')
            with os.fdopen(fd, 'wb') as fh:
                fh.write(('\n'.join(lines) + '\n').encode('utf-8'))
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, path)
        except OSError as exc:
            base.diag('shadow-append-failed: ' + str(exc))

    # ---------- M7-6 semantic activation (dual threshold + hysteresis) ----------

    def _session_state(self, p):
        session = p.get('session') or {}
        key = (str(session.get('sessionId', '')),
               str(session.get('workspaceKey', '')),
               session.get('scope'))
        if key not in self.session_states:
            self.session_states[key] = SessionSemanticState()
        return self.session_states[key]

    def _activation_features(self, p, candidates):
        """All feature groups recorded separately (task set §10).
        Audit H4 fixes: correction is NEGATIVE evidence; toolFailures carry
        explicit weight; recency consumes candidate occurredAt (now
        propagated through build_vectors -> dense_search)."""
        top = candidates[0]['score'] if candidates else 0.0
        second = candidates[1]['score'] if len(candidates) > 1 else 0.0
        evidence = p.get('evidence') if isinstance(p.get('evidence'), list) else []
        ev_seen = sum(int(e.get('seen') or 0) for e in evidence
                      if isinstance(e, dict))
        ev_cite = sum(int(e.get('cite') or 0) for e in evidence
                      if isinstance(e, dict))
        ev_correction = sum(int(e.get('correction') or 0) for e in evidence
                            if isinstance(e, dict))
        window = p.get('window') if isinstance(p.get('window'), list) else []
        tool_failures = sum(
            1 for s in window if isinstance(s, dict) and
            (s.get('errorName') or s.get('errorCode') or s.get('toolOk') is False))
        # P0: 缺失/非法 occurredAt 取中性 0.5（无候选仍 0.0），排除 bool/NaN/inf/异常未来时间
        import time as _t
        import math as _t_math
        recency = 0.5 if candidates else 0.0
        occurred = (candidates[0] or {}).get('occurredAt') if candidates else None
        now_ms = _t.time() * 1000
        if (type(occurred) in (int, float) and occurred > 0 and occurred <= now_ms and _t_math.isfinite(occurred)):
            age_days = max(0.0, (now_ms - occurred) / 86400000.0)
            recency = 1.0 / (1.0 + age_days / 30.0)
        return {
            'denseTop': round(float(top), 6),
            'denseMargin': round(float(max(0.0, top - second)), 6),
            'evidenceSeen': ev_seen, 'evidenceCite': ev_cite,
            'evidenceCorrection': ev_correction,
            'toolFailures': tool_failures,
            'recencyBoost': round(float(recency), 6),
        }

    def _semantic_score(self, f):
        w = self.activation_policy['w']
        # audit H4: correction LOWERS confidence (was wrongly positive)
        ev_term = max(-1.0, min(1.0,
                     f['evidenceSeen'] * 0.05 +
                     f['evidenceCite'] * 0.10 -
                     f['evidenceCorrection'] * 0.20))
        s = (w['top'] * f['denseTop'] + w['margin'] * min(1.0, f['denseMargin'] * 4)
             + w['evidence'] * ev_term + w['recency'] * f['recencyBoost']
             + w.get('toolFail', 0.05) * min(1.0, f['toolFailures'] * 0.5))
        return round(max(0.0, min(1.0, s)), 6)

    def _conflict_filter(self, p, candidates):
        """Audit H4 hard suppression: a memory carrying correction evidence is
        suppressed from candidates entirely (old claim must not activate)."""
        evidence = p.get('evidence') if isinstance(p.get('evidence'), list) else []
        corrected = {str(e.get('memoryId')) for e in evidence
                     if isinstance(e, dict) and int(e.get('correction') or 0) > 0}
        if not corrected or not candidates:
            return candidates, []
        kept = [c for c in candidates if c['memoryId'] not in corrected]
        dropped = [c['memoryId'] for c in candidates
                   if c['memoryId'] in corrected]
        return kept, dropped

    def _activation_decision(self, state, score):
        t_on = float(self.activation_policy['tOn'])
        t_off = float(self.activation_policy['tOff'])
        cooldown = int(self.activation_policy['cooldownObs'])
        if state.obs - state.lastEmitObs <= cooldown:
            return 'cooldown'
        if state.arming == 'suppressed':
            if score >= t_on:
                state.arming = 'armed'
                return 'emit'
            if score >= t_off:
                state.arming = 'prefetched'
                return 'prefetch'
            return 'suppress'
        if state.arming == 'prefetched':
            if score >= t_on:
                state.arming = 'armed'
                return 'emit'
            if score < t_off:
                state.arming = 'suppressed'
                return 'suppress'
            return 'prefetch'
        # armed: hysteresis - stay armed until score falls below T_off
        if score < t_off:
            state.arming = 'suppressed'
            return 'suppress'
        if score >= t_on and state.obs - state.lastEmitObs > cooldown:
            return 'emit'
        return 'hold'

    def _build_activation(self, req, p, candidates, score, features):
        pol = self.activation_policy
        session = p.get('session') or {}
        cursor = p.get('cursor') or {}
        obs = str(p.get('observationId', ''))
        miv = str((p.get('index') or {}).get('memoryIndexVersion', ''))
        level = 'hint'
        for bound, lv in pol['levelBands']:
            if score >= float(bound):
                level = lv
                break
        cands = []
        for i, c in enumerate(candidates[:int(pol['maxCandidates'])]):
            excerpt = (c.get('excerpt') or '')[:160]
            if len(excerpt.encode('utf-8')) > 480:
                excerpt = excerpt[:150]
            cands.append({
                'candidateId': 'cand_pre_' + base.first32(
                    base.sha_str('m7-semantic-cand\u0000' + obs + '\u0000' +
                                 c['memoryId'] + '\u0000' + str(i))),
                'memoryId': c['memoryId'], 'anchorId': c['anchorId'],
                'scope': c['scope'], 'sourceRef': c['sourceRef'],
                'sourceEpoch': c['sourceEpoch'], 'sourceVersion': c['sourceVersion'],
                'fileDigest': c['fileDigest'], 'recordDigest': c['recordDigest'],
                'score': round(min(1.0, max(0.0, c['score'])), 6),
                'excerpt': excerpt,
            })
        if not cands:
            return None
        activation_id = 'act_pre_' + base.first32(
            base.sha_str('m7-semantic-activation-pre-v1\u0000' + obs))
        created = req.get('sentAt', 0)
        ttl = int(pol['ttlSteps'])
        return {
            'schemaVersion': 1, 'namespace': base.NAMESPACE,
            'kind': 'activation_request',
            'activationId': activation_id, 'observationId': obs,
            'workerEpoch': str(req.get('workerEpoch', '')),
            'sessionId': str(session.get('sessionId', '')),
            'agentId': str(session.get('agentId', '')),
            'workspaceKey': str(session.get('workspaceKey', '')),
            'scope': session.get('scope'),
            'contextVersion': cursor.get('contextVersion'),
            'memoryIndexVersion': miv,
            'threshold': {
                'policyVersion': ACTIVATION_POLICY_VERSION,
                'score': score,
                'threshold': float(pol['tOn']),
                'reason': ('semantic dual-threshold t_on=%s score=%s top=%s'
                           % (pol['tOn'], score, features['denseTop']))[:160],
            },
            'level': level,
            'candidates': cands,
            'ttlSteps': max(1, min(10, ttl)),
            'createdAt': created,
            'expiresAt': created + max(1, min(10, ttl)) * 60000,
        }

    def _build_fv2_activation(self, req, p, candidates, out):
        """fv2 两车道决策 → ActivationRequestPre。候选/身份块复用 v1 构造器
        (同一 provenance 契约),判定块改用 fv2 策略版本与 reasonCodes;
        score=intentProb、threshold=tauHi(explicit 车道的放行量);
        level 固定 'excerpt'=最小内容级(full/checklist 需更严预算与用户策略,
        canary 不开放)。"""
        pol = self._fv2['policy'] if self._fv2 else {}
        th = pol.get('thresholds') or {}
        feats = out.get('features') or {}
        if not isinstance(feats, dict):
            feats = {}
        try:
            score = float(feats.get('intentProb') or 0.0)
        except (TypeError, ValueError):
            score = 0.0
        # v1 构造器的 reason 串引用 features['denseTop'];传快照避免 KeyError,
        # 该 threshold 块随后整体被 fv2 判定块覆写。
        act = self._build_activation(req, p, candidates, score,
                                     {'denseTop': feats.get('denseTop', 0)})
        if act is None:
            return None
        reasons = ','.join(str(x) for x in (out.get('reasonCodes') or []))

        def _num(x):
            try:
                return float(x or 0.0)
            except (TypeError, ValueError):
                return 0.0

        # 2026-09-14 P1-⑮:reason 串此前只有 lane/decision/reasonCodes,注入侧看不到
        # 0-1 相似度(intent 概率 / 稠密分 / 融合 margin)。数值段放在 reasonCodes **之前**,
        # 这样 160 字符截断只会砍掉代码列表,不会砍掉分值。
        act['threshold'] = {
            'policyVersion': featv2.ACTIVATION_POLICY_VERSION,
            'score': round(score, 6),
            'threshold': float(th.get('tauHi', 0.45)),
            'reason': ('fv2 lane=%s %s intent=%.2f dense=%.2f margin=%.2f %s' % (
                feats.get('lane'), out.get('decision'), score,
                _num(feats.get('denseTop')), _num(feats.get('margin')), reasons))[:160],
        }
        act['level'] = 'excerpt'
        return act

    def _append_activation_shadow(self, row):
        if not self.dsh_home:
            return
        d = self._semantic_dir()
        try:
            os.makedirs(d, exist_ok=True)
            path = os.path.join(d, 'activation-shadow.jsonl')
            lines = []
            if os.path.isfile(path):
                with open(path, encoding='utf-8') as f:
                    lines = [l for l in f.read().splitlines() if l.strip()]
            lines.append(base.dumps(row))
            lines = lines[-SHADOW_LOG_MAX:]
            fd, tmp = base.tempfile.mkstemp(dir=d, prefix='.tmp-actshadow-',
                                            suffix='.jsonl')
            with os.fdopen(fd, 'wb') as fh:
                fh.write(('\n'.join(lines) + '\n').encode('utf-8'))
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, path)
        except OSError as exc:
            base.diag('activation-shadow-append-failed: ' + str(exc))

    # ---------- M7-7 judgement shadow (audit only, never writes) ----------

    JUDGEMENT_POLICY = 'judgement_shadow_pre_v1'

    _J_MARKERS = ('CORRECTION', 'UPDATED', 'REVISED', 'FREEZE',
                  'HARD RULE', 'DECISION reversing', '纠正', '更新:',
                  '决定:', '冻结')

    def _judge_kind(self, text):
        t = str(text or '')
        low = t.lower()
        if any(m in t for m in self._J_MARKERS[:9]):
            return 'conflict_or_supersede_candidate'
        if any(k in low for k in ('runbook', 'checklist', '步骤', '手册', '流程')):
            return 'procedure_candidate'
        if any(k in low for k in ('http', 'registry', '.exe', 'error', '错误码',
                                  'stack', '路径', 'cmd')):
            return 'resource_candidate'
        if any(k in low for k in ('偏好', '规则', '用户偏好', 'preference',
                                  'convention')):
            return 'profile_candidate'
        if any(k in t for k in ('午饭', 'lunch', 'backup', '日程')) or \
                len(t) < 120:
            return 'working_only' if len(t) < 80 else 'episodic_candidate'
        return 'semantic_candidate'

    def _judgement_rows(self, p, candidates, query):
        miv = str((p.get('index') or {}).get('memoryIndexVersion', ''))
        cv = (p.get('cursor') or {}).get('contextVersion')
        rows = []
        top = candidates[:3]
        for rank, c in enumerate(top):
            kind = self._judge_kind(c.get('excerpt') or '')
            conf = round(min(0.95, 0.4 + 0.15 * float(c['score'])), 4)
            rows.append({
                'schemaVersion': 1, 'namespace': base.NAMESPACE,
                'policyVersion': self.JUDGEMENT_POLICY,
                'observationId': str(p.get('observationId', '')),
                'contextVersion': cv, 'memoryIndexVersion': miv,
                'kindCandidate': kind,
                'suggestion': 'keep_suggest',
                'sourceIds': [c['memoryId']],
                'supportEvidence': {'denseScore': c['score'], 'rank': rank,
                                    'queryChars': len(query)},
                'counterEvidence': ({} if rank > 0 else
                                    {'secondScore': candidates[1]['score']
                                     if len(candidates) > 1 else 0.0}),
                'confidence': conf,
            })
        # duplicate/merge hint: top pair with near-identical scores
        if len(candidates) >= 2 and \
                float(candidates[0]['score']) - float(candidates[1]['score']) < 0.01:
            rows.append({
                'schemaVersion': 1, 'namespace': base.NAMESPACE,
                'policyVersion': self.JUDGEMENT_POLICY,
                'observationId': str(p.get('observationId', '')),
                'contextVersion': cv, 'memoryIndexVersion': miv,
                'kindCandidate': 'semantic_candidate',
                'suggestion': 'merge_suggest',
                'sourceIds': [candidates[0]['memoryId'],
                              candidates[1]['memoryId']],
                'supportEvidence': {'scoreGap': round(float(
                    candidates[0]['score']) - float(candidates[1]['score']), 6)},
                'counterEvidence': {},
                'confidence': 0.5,
            })
        # supersede hint from explicit correction markers in top-5
        for c in candidates[:5]:
            if any(m in str(c.get('excerpt') or '') for m in self._J_MARKERS):
                rows.append({
                    'schemaVersion': 1, 'namespace': base.NAMESPACE,
                    'policyVersion': self.JUDGEMENT_POLICY,
                    'observationId': str(p.get('observationId', '')),
                    'contextVersion': cv, 'memoryIndexVersion': miv,
                    'kindCandidate': 'conflict_or_supersede_candidate',
                    'suggestion': 'supersede_suggest',
                    'sourceIds': [c['memoryId']],
                    'supportEvidence': {'markerHit': True,
                                        'denseScore': c['score']},
                    'counterEvidence': {},
                    'confidence': 0.6,
                })
                break
        return rows

    def _append_judgement_shadow(self, rows):
        if not self.dsh_home or not rows:
            return
        d = self._semantic_dir()
        try:
            os.makedirs(d, exist_ok=True)
            path = os.path.join(d, 'judgement-shadow.jsonl')
            lines = []
            if os.path.isfile(path):
                with open(path, encoding='utf-8') as f:
                    lines = [l for l in f.read().splitlines() if l.strip()]
            lines.extend(base.dumps(r) for r in rows)
            lines = lines[-SHADOW_LOG_MAX:]
            fd, tmp = base.tempfile.mkstemp(dir=d, prefix='.tmp-judge-',
                                            suffix='.jsonl')
            with os.fdopen(fd, 'wb') as fh:
                fh.write(('\n'.join(lines) + '\n').encode('utf-8'))
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, path)
        except OSError as exc:
            base.diag('judgement-shadow-append-failed: ' + str(exc))

    # ---------- overrides ----------

    def handle_index_commit(self, req):
        frames = super().handle_index_commit(req)
        accepted = bool(frames and frames[-1].get('payload', {}).get('accepted'))
        # ★#437:构建结果必须**随 commit ack 回传**,否则 JS 侧只看得见
        #   accepted=true 就把 (wsRef,scope) 写进 ready 缓存 ⇒ 构建失败的
        #   索引被当成就绪,同 miv 永不重建,而 dense_search 因 memoryIndexVersion
        #   不符恒返回 [] (静默退化)。父类 index_ack 支持 extra 透传,
        #   lib/m7-wire.js 的 validateIndexAckPayloadPre 对未知键放行(wire 只增)。
        # 口径:每个本次涉及的 key 一条 {persisted, chunks} 或 {error};未涉及的 key
        #   不带条目(JS 侧据此只校验「ack 里出现过的 key」)。
        # 注意:embedding 未配置(self.embedder is None)时**不报错** —— 那是「向量不适用」
        #   而不是「构建失败」:纯协议工作者(无 embedding)的 index ready 与向量能力无关,
        #   既有 m71/m73/m78 语义依赖这一点。真正要暴露的是「有 embedder 且构建抛异常」。
        vectors = {}
        ack_pl = frames[-1].get('payload') if (frames and isinstance(frames[-1], dict)) else {}
        ck_ws = str(ack_pl.get('workspaceRef') or '') if isinstance(ack_pl, dict) else ''
        ck_scope = str(ack_pl.get('scope') or '') if isinstance(ack_pl, dict) else ''
        committed_key = (ck_ws, ck_scope) if (ck_ws and ck_scope in ('Workspace', 'User')) else None
        if accepted and self.embedder is not None:
            # Only build vectors for the scope committed in THIS request (looping over all derived
            # scopes/workspaces blocked the single-threaded stdin loop and starved context_push/health).
            for key in ([committed_key] if committed_key else []):
                if key not in self.derived:
                    continue
                if self.vectors.get(key, {}).get('stale', True) or \
                   self.vectors.get(key, {}).get('memoryIndexVersion') != \
                   self.derived[key]['memoryIndexVersion']:
                    label = '%s|%s' % (key[0], key[1])
                    try:
                        persisted, n = self.build_vectors(*key)
                        vectors[label] = {'persisted': bool(persisted), 'chunks': int(n)}
                        base.diag('vectors built for %s: chunks=%d persisted=%s'
                                  % (key, n, persisted))
                    except Exception as exc:  # noqa: BLE001
                        vectors[label] = {'error': str(exc)[:160]}
                        base.diag('vector-build-failed %s: %s' % (key, exc))
        # 只有当**本工作者具备向量能力**（embedder 已就绪）时才带该字段：
        #   有 embedder ⇒ 必然带（哪怕 {} 表示「无需重建」），因此「带字段」等价于
        #   「向量能力在位」，JS 侧可据此区分「不适用（旧 worker/纯协议）」与「失败」。
        #   无 embedder ⇒ 不带字段（向量不适用，index ready 与向量能力无关）。
        if accepted and self.embedder is not None and frames and isinstance(frames[-1], dict):
            pl = frames[-1].get('payload')
            if isinstance(pl, dict):
                pl['vectors'] = vectors
        return frames

    def maybe_activation(self, req, p):
        """Semantic worker stage M7-3: no activations at all (fake path
        suppressed; real proactive activation arrives in M7-6)."""
        return None

    def handle_context_push(self, req):
        """Wrapper: any exception in the semantic pipeline is persisted to
        fv2-debug.log before re-raising (protocol layer turns it into an
        error frame; without this log the failure was invisible on live)."""
        try:
            return self._handle_context_push_impl(req)
        except Exception as exc:  # noqa: BLE001
            try:
                dbg = os.path.join(self.dsh_home or '', 'memory',
                                   'semantic', 'fv2-debug.log')
                with open(dbg, 'a', encoding='utf-8') as f:
                    f.write('CTX-PUSH-EXC: %s\n%s\n' % (
                        repr(exc)[:300],
                        __import__('traceback').format_exc()[-1800:]))
            except Exception:
                pass
            raise

    def _handle_context_push_impl(self, req):
        frames = super().handle_context_push(req)
        p = req.get('payload') or {}
        if not (frames and frames[0].get('payload', {}).get('accepted')):
            return frames
        miv = str((p.get('index') or {}).get('memoryIndexVersion', ''))
        if not base.RE_IDX.match(miv):
            return frames
        text_parts = []
        for seg in ([p.get('trigger')] + list(p.get('window') or [])):
            if isinstance(seg, dict) and isinstance(seg.get('text'), str):
                text_parts.append(seg['text'])
        query = ' '.join(text_parts)[-2000:]
        session = p.get('session') or {}
        candidates = self.dense_search(query, str(session.get('workspaceKey', '')),
                                       session.get('scope'), miv) or []
        conflict_dropped = []
        if candidates:
            # audit H4: corrected memories are hard-suppressed before ranking
            candidates, conflict_dropped = self._conflict_filter(p, candidates)
            # D6 frozen fusion (M7-7.5): weighted hybrid, not dense-only
            candidates = self.hybrid_rank(candidates, query,
                                          str(session.get('workspaceKey', '')),
                                          session.get('scope'), miv)
        if candidates:
            self._append_shadow({
                'schemaVersion': 1,
                'namespace': base.NAMESPACE,
                'policyVersion': 'semantic_shadow_pre_v1',
                'observationId': str(p.get('observationId', '')),
                'workerEpoch': str(req.get('workerEpoch', '')),
                'memoryIndexVersion': miv,
                'method': self.search_policy['mode'],
                'queryChars': len(query),
                'conflictDropped': conflict_dropped,
                'candidates': candidates,
            })
        # ---- M7-7 judgement shadow (audit only) ----
        if candidates:
            self._append_judgement_shadow(self._judgement_rows(p, candidates,
                                                                query))
        # ---- M7-6 dual-threshold activation (shadow default) ----
        # no corpus view / no candidates at all -> nothing semantic to say;
        # activation path stays silent (fail closed, no log noise)
        if candidates:
            state = self._session_state(p)
            state.obs += 1
            features = self._activation_features(p, candidates)
            score = self._semantic_score(features)
            decision = self._activation_decision(state, score)
            state.lastScore = score
            state.lastFeatures = features
            row = {
                'ts': int(time.time()),
                'schemaVersion': 1, 'namespace': base.NAMESPACE,
                'policyVersion': ACTIVATION_POLICY_VERSION,
                'mode': self.activation_policy['mode'],
                'observationId': str(p.get('observationId', '')),
                'obs': state.obs, 'score': score, 'decision': decision,
                'arming': state.arming,
                'features': features,
            }
            if decision == 'emit':
                state.lastEmitObs = state.obs
                act = self._build_activation(req, p, candidates, score, features)
                if act is None:
                    row['decision'] = 'emit-blocked-no-candidates'
                else:
                    row['activationId'] = act['activationId']
                    row['level'] = act['level']
                    # ===== H 批 · v1 车道正式退休（2026-09-30 用户裁定）=====
                    # 【定位｜仅调参实验 · 不可接入正式用户线】
                    # 本车道（M7-6 双阈值）是**校准期**机制：其策略工件（tOn/tOff/cooldownObs）append-only、
                    # configHash 冻结，决定了它必须与用户运营面隔离。
                    #
                    # 发射权**已退休**：
                    #   · 正式用户线的发帧**唯一入口** = fv2 emit bridge（受 activationEmitMode 门控）；
                    #   · 本车道继续跑判定并**照写 shadow 行**（activation-shadow.jsonl），
                    #     供双阈值标定 / 离线评测使用 —— 这是它唯一被保留的用途。
                    #
                    # 退休理由：本车道读 activationPolicy.mode，而该键在用户面**零写入点**
                    #   （设置页 / 新手向导 / semantic-emit 端点三处全只写 activationEmitMode）。
                    #   两把钥匙 = 两条用户无法自洽控制的投递路径；少一把钥匙，就少一条「用户开了却不生效」的歧路。
                    #
                    # ⚠️ 禁止复活：不得在此处重新 append activation_request 帧。
                    #    该不变量由 tests/smoke/smoke-test-h1-v1-lane-retired.mjs 真执行守卫。
                    pass  # 退休：不再发帧（此前为 activationPolicy.mode / activationEmitMode 双路放行）
            self._append_activation_shadow(row)
        # ---- feature v2 two-lane decision (shadow rows always; wire emits
        # gated by embedding-config activationEmitMode, default shadow) ----
        try:
            self._fv2_shadow_decide(req, p, candidates or [], frames)
        except Exception as _fv2_err:
            base.diag('fv2-callsite-error: ' + str(_fv2_err)[:300])
        # 2026-09-30 G 批 · 发射闸单钥匙化：单钥匙化后 v1(M7-6) 与 fv2 两车道可能对**同一 observation** 各产一帧；
        # 两者 activationId 同源（均走 _build_activation，只由 obs 派生）⇒ 同 id 双帧。
        # 不靠下游收件箱的「重复」门兜底：此处按 activationId **保序去重**（保留首帧）。
        try:
            _seen_aid, _uniq = set(), []
            for _f in frames:
                _aid = ''
                if isinstance(_f, dict) and _f.get('type') == 'activation_request':
                    _pl = _f.get('payload') or {}
                    _ac = _pl.get('activation') if isinstance(_pl, dict) else None
                    _aid = str((_ac or {}).get('activationId') or '') if isinstance(_ac, dict) else ''
                    if _aid and _aid in _seen_aid:
                        continue
                    if _aid:
                        _seen_aid.add(_aid)
                _uniq.append(_f)
            frames = _uniq
        except Exception as _dd_err:
            base.diag('activation-dedup-error: ' + str(_dd_err)[:200])
        return frames

    def handle_frame(self, req):
        import traceback as _tb
        import sys as _sys
        # ★#458：每帧前做一次**节流的**配置漂移检查。热安全键（activationEmitMode 等）
        #   就地生效；需要换进程的键只记进 self._configDrift，由 health 帧回给 JS 触发重启。
        #   节流 1s：配置保存是低频操作，1s 内重复读盘没有收益，但能保证「保存后下一帧即生效」。
        try:
            self.reload_hot_config(1.0)
        except Exception as _cfg_exc:  # 配置检查失败绝不影响协议主流程
            base.diag('config-hot-check-failed: ' + str(_cfg_exc)[:200])
        try:
            # P13:recall_rank 在 base dispatch(worker_v1.handle_frame)白名单外,在此拦截。
            if req.get('type') == 'recall_rank':
                return self.handle_recall_rank(req)
            if req.get('type') == 'recall_embed':
                return self.handle_recall_embed(req)
            return super().handle_frame(req)
        except Exception:
            _sys.stderr.write('[fv2-trace] ' + _tb.format_exc() + '\n')
            raise

    def handle_recall_rank(self, req):
        """P13:recall 的 C3 语义臂 —— 只读 dense_search(三重过滤:workspaceRef+scope+miv),
        不写回、不改索引、不新造存储;embedder 未就绪/无 vectors/encode 失败/任何异常
        → scores=[] fail-soft(不抛,JS 侧据此回退 C2→词法)。"""
        p = req.get('payload') or {}
        miv = str(p.get('memoryIndexVersion', p.get('miv', '')))
        scores = []
        try:
            hits = self.dense_search(
                str(p.get('query', '')),
                str(p.get('workspaceKey', '')),
                str(p.get('scope', 'Workspace')),
                miv,
                top_k=max(1, min(64, int(p.get('topK') or 20))),
            )
            scores = [{'memoryId': h['memoryId'], 'score': h['score']} for h in hits]
        except Exception as exc:  # noqa: BLE001
            base.diag('recall_rank-failed: ' + str(exc))
        return [self._frame(req, 'recall_rank_result',
                            {'scores': scores, 'miv': miv})]

    def handle_recall_embed(self, req):
        """只读纯计算嵌入 RPC：复用已加载的 self.embedder，不写盘、不改索引/miv。

        业务校验失败或推理异常一律返回 recall_embed_result（ok=False + errorCode），
        不回显用户正文；帧类型恒为 recall_embed_result 以匹配 Host expectedType。
        """
        import math as _math

        model_id = 'bge-m3-onnx-int8-pre-v1'
        t0 = time.monotonic()

        def _biz_req_id():
            p0 = req.get('payload')
            if isinstance(p0, dict) and p0.get('requestId') is not None:
                return str(p0.get('requestId'))
            return str(req.get('requestId', '') or '')

        def _fail(code):
            return [self._frame(req, 'recall_embed_result', {
                'ok': False, 'schemaVersion': 1, 'requestId': _biz_req_id(),
                'errorCode': code, 'errors': [], 'items': [],
            })]

        try:
            p = req.get('payload')
            if not isinstance(p, dict):
                return _fail('bad-schema')
            if p.get('schemaVersion') != 1 or isinstance(p.get('schemaVersion'), bool):
                return _fail('bad-schema')
            mode = p.get('mode')
            if mode not in ('passage', 'query'):
                return _fail('bad-schema')
            items = p.get('items')
            if not isinstance(items, list):
                return _fail('bad-schema')
            if p.get('modelId') is not None and p.get('modelId') != model_id:
                return _fail('wrong-model')

            if mode == 'query':
                if len(items) != 1:
                    return _fail('batch-too-large' if len(items) > 1 else 'bad-schema')
            else:
                if len(items) == 0:
                    return _fail('bad-schema')
                if len(items) > 8:
                    return _fail('batch-too-large')

            tok_limit = 480 if mode == 'passage' else 240
            tokenizer = getattr(self.embedder, 'tokenizer', None) if self.embedder is not None else None
            cleaned = []
            over_items = []
            for it in items:
                if not isinstance(it, dict):
                    return _fail('item-invalid')
                iid = it.get('itemId')
                cid = it.get('chunkId')
                text = it.get('text')
                if (not isinstance(iid, str) or not iid or len(iid) > 512
                        or not isinstance(cid, str) or not cid or len(cid) > 512
                        or not isinstance(text, str) or not text):
                    return _fail('item-invalid')
                if len(text) > 1800:
                    return _fail('item-too-long')
                try:
                    if tokenizer is None:
                        n_tok = len(text)
                    else:
                        enc = tokenizer(text, add_special_tokens=False)
                        ids = enc['input_ids'] if isinstance(enc, dict) else getattr(enc, 'input_ids', None)
                        n_tok = len(ids)
                except Exception:
                    n_tok = len(text)
                if n_tok > tok_limit:
                    if mode == 'passage' and len(items) > 1:
                        over_items.append({'itemId': iid, 'chunkId': cid, 'error': 'item-too-long'})
                        continue
                    return _fail('item-too-long')
                cleaned.append({'itemId': iid, 'chunkId': cid, 'text': text})
            if not cleaned and over_items:
                return [self._frame(req, 'recall_embed_result', {
                    'ok': True, 'schemaVersion': 1, 'requestId': _biz_req_id(),
                    'provider': model_id, 'modelId': model_id,
                    'dimension': 1024, 'dtype': 'float32', 'normalization': 'l2',
                    'mode': mode, 'items': [], 'errors': over_items,
                    'elapsedMs': max(0, int(round((time.monotonic() - t0) * 1000))),
                })]

            if self.embedder is None:
                return _fail('embedder-not-ready')

            texts = [c['text'] for c in cleaned]
            if mode == 'passage':
                raw_vecs = self.embedder.encode_texts(texts)
            else:
                qv = self.embedder.encode_query(texts[0])
                if (isinstance(qv, list) and qv and isinstance(qv[0], (int, float))) or (
                        not isinstance(qv, list) and hasattr(qv, 'ndim') and int(qv.ndim) == 1):
                    raw_vecs = [qv]
                else:
                    raw_vecs = qv
            if raw_vecs is None or len(raw_vecs) != len(cleaned):
                return _fail('embed-failed')

            out_items = []
            for idx, c in enumerate(cleaned):
                vec = [float(x) for x in raw_vecs[idx]]
                if len(vec) != 1024 or not all(_math.isfinite(x) for x in vec):
                    return _fail('embed-failed')
                norm = _math.sqrt(sum(x * x for x in vec))
                if not _math.isfinite(norm) or norm <= 0.0:
                    return _fail('embed-failed')
                if not (0.98 <= norm <= 1.02):
                    vec = [x / norm for x in vec]
                    norm2 = _math.sqrt(sum(x * x for x in vec))
                    if norm2 > 0.0 and abs(norm2 - 1.0) > 1e-6:
                        vec = [x / norm2 for x in vec]
                out_items.append({'itemId': c['itemId'], 'chunkId': c['chunkId'], 'vector': vec})

            elapsed_ms = max(0, int(round((time.monotonic() - t0) * 1000)))
            return [self._frame(req, 'recall_embed_result', {
                'ok': True, 'schemaVersion': 1, 'requestId': _biz_req_id(),
                'provider': model_id, 'modelId': model_id,
                'dimension': 1024, 'dtype': 'float32', 'normalization': 'l2',
                'mode': mode, 'items': out_items, 'errors': over_items, 'elapsedMs': elapsed_ms,
            })]
        except Exception as exc:  # noqa: BLE001 - 绝不让 worker 主循环崩掉
            try:
                base.diag('recall_embed-failed: ' + type(exc).__name__)
            except Exception:
                pass
            return _fail('embed-failed')

    def handle_close_session(self, req):
        p = req.get('payload') or {}
        sid = str(p.get('sessionId', ''))
        if sid:
            for key in [k for k in self.session_states if k[0] == sid]:
                del self.session_states[key]
        return super().handle_close_session(req)

    def handle_health(self, req):
        frames = super().handle_health(req)
        payload = frames[0]['payload']
        payload['worker'] = 'semantic'
        payload['capabilities'] = ['index-sync-v1', 'embedding-shadow-v1']
        payload['embedding'] = self.embedding_view()
        # ★#458：把「需要换进程才生效的配置漂移」显式回给 JS 侧（sidecar 据此换代重启）。
        #   空对象 = 无漂移。不静默：JS 侧见到非空即重启，用户保存后下一帧就换上新配置。
        payload['configDrift'] = dict(self._configDrift or {})
        payload['featuresV2'] = {
            'loaded': self._fv2 is not None,
            'invalid': self._fv2_invalid or None,
            'rowsWritten': self._fv2_rows,
        }
        return frames

    # ---- feature v2 shadow wiring (round-1) ----

    def _fv2_append(self, filename, obj):
        if not self.dsh_home:
            return
        d = self._semantic_dir()
        try:
            os.makedirs(d, exist_ok=True)
            path = os.path.join(d, filename)
            prev = []
            if os.path.isfile(path):
                with open(path, encoding='utf-8') as f:
                    prev = [l for l in f.read().splitlines() if l.strip()]
            prev.append(base.dumps(obj))
            prev = prev[-256:]
            fd, tmp = base.tempfile.mkstemp(dir=d, prefix='.tmp-fv2-',
                                            suffix='.jsonl')
            with os.fdopen(fd, 'wb') as fh:
                fh.write(('\n'.join(prev) + '\n').encode('utf-8'))
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, path)
        except OSError as exc:
            base.diag('fv2-append-failed: ' + str(exc))

    def _fv2_repetition(self, sid, query):
        """30-min decayed counters; logging-only, never activates."""
        now = time.time()
        topic = featv2.normalize_text(query)[:24]
        key = (sid, hashlib.sha256(topic.encode('utf-8')).hexdigest()[:16])
        st = self._fv2_rep.get(key) or {'mentions': 0, 'failures': 0,
                                        'lastSeen': 0}
        if now - st['lastSeen'] > 1800:
            st['mentions'] = 0
            st['failures'] = 0
        st['mentions'] += 1
        st['lastSeen'] = int(now)
        self._fv2_rep[key] = st
        return {'topicKey': key[1], 'mentions': st['mentions'],
                'failures': st['failures'], 'decayWindowSec': 1800}

    def _intent_config_hash(self):
        ip_path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                               'policies', 'recall_intent_lr_v1.json')
        try:
            with open(ip_path, encoding='utf-8') as f:
                ip = json.load(f)
            probe = {k: v for k, v in ip.items() if k != 'configHash'}
            payload = json.dumps(probe, sort_keys=True, ensure_ascii=False)
            return 'cfgh_' + hashlib.sha256(
                payload.encode('utf-8')).hexdigest()[:32]
        except Exception as exc:
            base.diag('intent-hash-failed: ' + str(exc))
            return None

    def _fv2_shadow_decide(self, req, p, candidates, frames):
        try:
            dbg = os.path.join(self.dsh_home or '', 'memory', 'semantic',
                               'fv2-debug.log')
            with open(dbg, 'a', encoding='utf-8') as f:
                f.write('CALLED obs=%s ncand=%s fv2=%s nrefs=%s nev=%s ws=%s\n' % (
                    str(p.get('observationId', ''))[:24],
                    len(candidates) if candidates else 0,
                    self._fv2 is not None,
                    len(p.get('memoryRefs') or []),
                    len(p.get('evidence') or []),
                    str((p.get('session') or {}).get('workspaceKey', ''))[-16:]))
        except Exception:
            pass
        """Round-1: compute the feature-v2 decision alongside v1 and append a
        bounded shadow row. Never emits frames; fail closed when policy
        artifacts are invalid. No raw query text or absolute paths are
        persisted (hash + chars only)."""
        obs = str(p.get('observationId', ''))
        session = p.get('session') or {}
        sid = str(session.get('sessionId', ''))
        query = ' '.join(
            seg.get('text') for seg in ([p.get('trigger')] +
                                        list(p.get('window') or []))
            if isinstance(seg, dict) and isinstance(seg.get('text'), str))[-2000:]
        base_row = {
            'schemaVersion': 1, 'namespace': base.NAMESPACE,
            'featurePolicyVersion': (featv2.FEATURES_POLICY_VERSION
                                     if featv2 else None),
            'observationId': obs, 'queryChars': len(query),
            'candidateCount': len(candidates or []),
            'v1Available': bool(candidates),
        }
        if self._fv2 is None:
            base_row.update({'shadowReason': 'policy-invalid',
                             'error': self._fv2_invalid[:160]})
            self._fv2_rows += 1
            self._fv2_append('activation-shadow-v2.jsonl', base_row)
            return
        try:
            head = self._fv2['head']
            pol = self._fv2['policy']
            intent = featv2.infer_recall_intent(query, head)
            dact = featv2.infer_dialogue_act(query, intent)
            tneed = featv2.infer_task_need(dact)
            top = candidates[0] if candidates else None
            cand_text = ''
            ws_ref_key = None
            if top is not None:
                for key in self.derived:
                    recs = self.derived[key].get('records') or []
                    if any(rr['memoryId'] == top['memoryId'] for rr in recs):
                        ws_ref_key = key
                        for rr in recs:
                            if rr['memoryId'] == top['memoryId']:
                                cand_text = rr.get('text') or ''
                                break
                        break
            containment = featv2.lexical_containment(query, cand_text)
            dense_top = float(top['score']) if top else 0.0
            second = (float(candidates[1]['score'])
                      if len(candidates) > 1 else 0.0)
            margin = max(0.0, dense_top - second)
            tl = query.lower()
            mark = int(any(x in tl for x in
                           featv2.INTERROG + featv2.RECALL_CTX))
            mem_ref_ids = {mr.get('memoryId')
                           for mr in (p.get('memoryRefs') or [])
                           if isinstance(mr, dict)}
            # 2026-08-30 candidateHit 接缝修复(变体 A,受控 shadow 14 条对账发现):
            # 生产 refs=JS 词法臂(快照),与稠密 top-K 交集窄 → candidateHit 12/12 False
            # → 高 intent 全 suppress。变体 A(candidatehit_variant_replay,63 gold 复放:
            # precision 0.846 / emitOnSup 0):词法臂对 top-K 候选有实质 BM25 命中(≥12.0,
            # activate 与 non-activate 在此分离)即信任单臂证据。baseline 交集仍保留。
            max_lex_raw = 0.0
            try:
                _lex_key = (wsref_of(str(session.get('workspaceKey', ''))),
                            session.get('scope'))
                _lex_entry = self.derived.get(_lex_key) or {}
                _lex_miv = _lex_entry.get('memoryIndexVersion')
                _lex_cached = getattr(self, '_lex_bm25_cache', None)
                if not _lex_cached or _lex_cached[0] != _lex_miv:
                    _lex_docs = [(rr.get('memoryId'), rr.get('text') or '')
                                 for rr in (_lex_entry.get('records') or [])]
                    _lex_cached = (_lex_miv,
                                   LexicalBM25([_tokenize(t) for _, t in _lex_docs]),
                                   {mid: i for i, (mid, _) in enumerate(_lex_docs)})
                    self._lex_bm25_cache = _lex_cached
                _qt = _tokenize(query)
                for c in candidates:
                    _di = _lex_cached[2].get(c.get('memoryId'))
                    if _di is not None:
                        _s = _lex_cached[1].score(_qt, _di)
                        if _s > max_lex_raw:
                            max_lex_raw = _s
            except Exception:
                max_lex_raw = 0.0
            candidate_hit = bool(mem_ref_ids &
                                 {c['memoryId'] for c in candidates}) \
                or max_lex_raw >= 12.0
            rep = self._fv2_repetition(sid, query)
            evidence = (p.get('evidence')
                        if isinstance(p.get('evidence'), list) else [])
            cand_ids = {c['memoryId'] for c in candidates}

            def _evidence_gate(field):
                """Per-candidate hard gate (controlled-shadow 2026-08-25
                finding: a session-wide any() gate let one stale/corrected
                memory anywhere in the evidence stream permanently suppress
                ALL 94 observations; the gate may only fire when the affected
                memoryId is among the CURRENT top-K candidates). See
                docs/M7-ACTIVATION-V2-CONTROLLED-SHADOW.md §3."""
                return any(e.get('memoryId') in cand_ids and
                           (e.get('freshness') == 'stale' if field == 'stale'
                            else int(e.get(field) or 0) > 0)
                           for e in evidence if isinstance(e, dict))

            correction_gate = _evidence_gate('correction')
            stale_gate = _evidence_gate('stale')
            # F1 降版本容忍(2026-08-31,docs/A3-RISK-ASSESSMENT-20260830.md):
            # 候选本身就是当前语料快照检索出来的记录(digest 与语料同版本),而 evidence
            # aggregate 的 stale 只表示「最近一条证据事件描述的是旧版本 digest」——语料
            # 每次重锚定(每日日志追加)都会让全部历史证据一夜变 stale,压制窗口随之振荡
            # (实测 35/64 记忆 stale,emit 全灭,靠用户恰好发起读取才自愈)。纠正风险已由
            # correction 门独立覆盖;stale 门据此降级:不进 hardGates(不再 suppress/
            # prefetch 压制),只作为 reasonCodes 标注 + emit 降 prefetch 的软信号保留。
            # 不动 fv2 决策核(hardGates 仍透传 correction)。
            features = {
                'id': obs, 'text': query,
                'denseTop': round(dense_top, 6), 'margin': round(margin, 6),
                'containment': round(containment, 4), 'mark': mark,
                'nCand': len(candidates), 'candidateHit': candidate_hit,
                'resolvedTargets': None, 'requiredHint': None,
                'hardGates': {'correction': correction_gate},
                'repetition': rep,
                'requiresRelayFlag': False, 'piiClass': 'unknown',
            }
            out = featv2.decide_activation_v2(features, head, pol)
            # stale 软处理(2026-08-27 优化④ 语义保留):emit 遇 stale 降级为 prefetch
            # (stale 内容不注入,保留预取),并标记 staleDowngraded 供索引刷新。
            if stale_gate and out.get('decision') == 'emit':
                out['decision'] = 'prefetch'
                out['reasonCodes'] = list(out.get('reasonCodes') or []) + ['stale_downgraded']
            nh = hashlib.sha256(featv2.normalize_text(query).encode(
                'utf-8')).hexdigest()[:16]
            row = {
                'ts': int(time.time()),
                'schemaVersion': 1, 'namespace': base.NAMESPACE,
                'policyVersions': {
                    'features': featv2.FEATURES_POLICY_VERSION,
                    'intent': featv2.INTENT_POLICY_VERSION,
                    'activation': featv2.ACTIVATION_POLICY_VERSION},
                'configHashes': {
                    'activation': pol['configHash'],
                    'intent': self._intent_config_hash()},
                'goldDigest': pol['goldDigest'],
                'mode': pol['mode'],
                'observationId': obs, 'queryChars': len(query),
                'normTextHash': nh,
                'normTextLen': len(featv2.normalize_text(query)),
                'maxLexRaw': round(max_lex_raw, 3),
                'lane': out.get('features', {}).get('lane'),
                'decision': out['decision'],
                'reasonCodes': out['reasonCodes'],
                'features': out.get('features'),
                'candidateProvenance': [
                    {'memoryId': c['memoryId'],
                     'recordDigest': c['recordDigest']}
                    for c in candidates[:3]],
                'candidateHit': candidate_hit,
                'requiresCrossWorkspaceRelay':
                    bool(features['requiresRelayFlag']),
                'piiClass': features['piiClass'], 'advisoryOnly': None,
            }
            self._fv2_rows += 1
            row['rowsWritten'] = self._fv2_rows
            self._fv2_append('activation-shadow-v2.jsonl', row)
            # ---- fv2 emit bridge:shadow 行恒写(观测连续性);发射仅在上面的
            # activationEmitMode 门放行时发生。canary-explicit 只发 explicit 车道;
            # proactive 车道 round-1 本就到 prefetch 为止,结构上不会发射。----
            _feats = out.get('features') or {}
            _lane = str(_feats.get('lane') or '') if isinstance(_feats, dict) else ''
            if (out.get('decision') == 'emit'
                    and (self.activation_emit_mode == 'active'
                         or (self.activation_emit_mode == 'canary-explicit'
                             and _lane == 'explicit'))):
                _act = self._build_fv2_activation(req, p, candidates or [], out)
                if _act is not None:
                    frames.append(self._frame(req, 'activation_request',
                                              {'activation': _act},
                                              fid_prefix='act_'))
                    base.diag('fv2-emit act=%s lane=%s mode=%s' % (
                        str(_act.get('activationId', ''))[:24], _lane,
                        self.activation_emit_mode))
        except Exception as exc:  # fail closed; retrieval unaffected
            import traceback as _tb2
            base.diag('FV2-DEEP:' + chr(10) + _tb2.format_exc()[-3000:])
            base.diag('fv2-decide-failed: ' + str(exc)[:200])
            self._fv2_rows += 1
            self._fv2_append('activation-shadow-v2.jsonl', {
                'shadowReason': 'decide-failed',
                'error': str(exc)[:200], 'observationId': obs})


def _with_model_revision_fingerprint(cfg):
    """Stamp modelRevision with a deterministic fingerprint of the ONNX weights file when not explicit.

    Without this, switching modelDir/onnxFile under the same provider (bge-m3-onnx-int8-pre-v1) left
    modelRevision at the constant 'hash' (GPT audit P1), causing persisted Python vectors and JS C3
    pools to mix vectors produced by two different models in the same vector space. Same weights file
    keeps the same fingerprint (size + mtime + path), so restarts still hit cache.
    """
    if not isinstance(cfg, dict) or not str(cfg.get('modelDir') or '').strip():
        return cfg
    if str(cfg.get('modelRevision') or '').strip() and str(cfg.get('modelRevision')).strip() != 'hash':
        return cfg
    try:
        base = str(cfg.get('modelDir') or '').strip()
        rel = str(cfg.get('onnxFile') or 'onnx/model_int8.onnx').strip() or 'onnx/model_int8.onnx'
        full = os.path.join(base, *rel.split('/'))
        st = os.stat(full)
        mtime_s = int(st.st_mtime)
        key = '{}|{}|{}|{}'.format(base.replace(chr(92), '/'), rel, int(st.st_size), mtime_s).lower()
        digest = hashlib.sha256(key.encode('utf-8')).hexdigest()[:16]
        out = dict(cfg)
        out['modelRevision'] = 'fp:' + digest
        return out
    except Exception:
        return cfg


def load_embedding_config_from_env(dsh_home=''):
    """M7-8 live path: env var overrides; otherwise fall back to a
    host-provisioned config at <dsh-home>/memory/semantic/embedding-config.json
    so the real provider survives restarts without env inheritance.

    ★#464（2026-11-02）：**首尾空白规范化必须与 JS 侧同源**。
    旧实现原样使用 env 值 ⇒ JS 认为「override 生效」、Python 认为「没有配置」
    （同一份配置两种结论；探针实测：env 带首尾空白 ⇒ JS configOk=true / Python {}）。
    现与 lib/embedding-config.js 的 normalizeConfigPathPre 逐条对齐：
      ① 只剥首尾空白，路径**内部**空格原样保留（'C:/Program Files/x.json' 不受影响）；
      ② **纯空白 = 未设置**（不是「配置了一个空路径」）⇒ 回落默认路径；
      ③ dsh_home 同样剥首尾，避免宿主传入带空白的 home 导致拼出坏路径。
    """
    path = os.environ.get(EMBEDDING_CONFIG_ENV, '').strip()
    home = (dsh_home or '').strip()
    if not path and home:
        cand = os.path.join(home, 'memory', 'semantic',
                            'embedding-config.json')
        if os.path.isfile(cand):
            path = cand
    if not path:
        return {}
    try:
        with open(path, encoding='utf-8') as f:
            cfg = json.load(f)
        return _with_model_revision_fingerprint(cfg) if isinstance(cfg, dict) else {}
    except (OSError, ValueError) as exc:
        base.diag('embedding-config-unreadable: ' + str(exc))
        return {}


def load_embedding_config_with_drift(dsh_home=''):
    """★#458：读配置 + **判断它是否与调用方持有的那份一致**。

    返回 (cfg, drift)。drift 说明「上一次读到的配置」与本进程**启动时快照**相比，
    哪些键变了、其中哪些必须换进程才能生效。长驻 worker 用它做两件事：
      · HOT 键变了 ⇒ 就地重读并应用（不必重启，见 SemanticWorker.reload_hot_config）；
      · RESTART 键变了 ⇒ 在 health 里回 configDrift，由 JS 侧换代重启。
    """
    cfg = load_embedding_config_from_env(dsh_home)
    return cfg


def config_drift(startup_cfg, disk_cfg):
    """比对「启动快照」与「磁盘现值」，返回 {@{...}} 结构化漂移账。

    ★#458 判据：**只有真的变了才算漂移**。比的是键的取值（== 比较），不是文件 mtime ——
    因为 semantic-emit 会重写整个 JSON（未变的键也在文件里重排），用 mtime 会把
    「内容没变但文件被碰过」误判成漂移，导致每次保存都重启 worker。
    """
    a = startup_cfg if isinstance(startup_cfg, dict) else {}
    b = disk_cfg if isinstance(disk_cfg, dict) else {}
    keys = set(a.keys()) | set(b.keys())
    changed = sorted(k for k in keys if a.get(k) != b.get(k))
    hot = [k for k in changed if k in HOT_RELOADABLE_CONFIG_KEYS]
    hard = [k for k in changed if k in RESTART_REQUIRED_CONFIG_KEYS]
    # 既不在热更集也不在重启集的键：保守归入 hard（未知键不敢热更，宁可换进程）
    other = [k for k in changed if k not in HOT_RELOADABLE_CONFIG_KEYS
             and k not in RESTART_REQUIRED_CONFIG_KEYS]
    return {
        'changed': changed,
        'hot': hot,
        'restartRequired': hard + other,
        'wantRestart': bool(hard or other),
    }


def run_loop(worker):
    """Byte-level twin of worker_v1.main()'s stdin/stdout loop, bound to
    the semantic worker. Kept as a copy so the tested M7-0 file stays
    untouched."""
    out = sys.stdout.buffer
    inp = sys.stdin.buffer
    while True:
        raw = inp.readline(base.MAX_LINE_BYTES + 2)
        if raw == b'':
            break
        ended_with_newline = raw.endswith(b'\n')
        line = raw[:-1] if ended_with_newline else raw
        oversized = (len(line) > base.MAX_LINE_BYTES) or (
            not ended_with_newline and len(raw) >= base.MAX_LINE_BYTES + 1)
        if oversized:
            err = worker.error_frame({'requestId': '', 'workerEpoch': '',
                                      'sentAt': 0}, 'line-oversize')
            out.write((base.dumps(err) + '\n').encode('utf-8'))
            out.flush()
            break
        req_for_error = {'requestId': '', 'workerEpoch': '', 'sentAt': 0}
        try:
            obj = json.loads(line.decode('utf-8'))
            if isinstance(obj, dict):
                req_for_error = {'requestId': str(obj.get('requestId', '')),
                                 'workerEpoch': str(obj.get('workerEpoch', '')),
                                 'sentAt': obj.get('sentAt', 0)}
        except (UnicodeDecodeError, ValueError):
            obj = None
        # recall_rank 只扩展类型白名单（#270）：先把类型代换为白名单内的占位类型，
        # 再走完整的 envelope_shape_ok —— protocolVersion / frameId / requestId /
        # workerEpoch / payload / sentAt 逐项照常校验，不再因为类型在白名单外而整体绕过。
        # recall_embed 与 recall_rank 同样只做类型白名单代换，其余 envelope 字段照常严格校验；
        # 校验后恢复 obj 原 type，保证 handle_frame 收到真实类型。
        obj_real = obj
        if isinstance(obj_real, dict) and obj_real.get('type') == 'recall_embed':
            obj = dict(obj_real, type='recall_rank')
        envelope = dict(obj, type='health') if isinstance(obj, dict) and obj.get('type') == 'recall_rank' else obj
        if not base.envelope_shape_ok(envelope):
            obj = obj_real
            out.write((base.dumps(worker.error_frame(req_for_error,
                                                     'invalid-envelope')) + '\n').encode('utf-8'))
            out.flush()
            worker.counts['errors'] += 1
            continue
        obj = obj_real
        if worker.expect_epoch and obj['workerEpoch'] != worker.expect_epoch:
            out.write((base.dumps(worker.error_frame(req_for_error,
                                                     'epoch-mismatch')) + '\n').encode('utf-8'))
            out.flush()
            worker.counts['errors'] += 1
            continue
        try:
            frames = worker.handle_frame(obj)
        except base.ProtocolError as exc:
            worker.counts['errors'] += 1
            frames = [worker.error_frame(req_for_error, exc.code, exc.detail)]
        except Exception as exc:  # noqa: BLE001 - worker never dies on a bad frame
            worker.counts['errors'] += 1
            frames = [worker.error_frame(req_for_error, 'internal-error',
                                         str(exc)[:120])]
        for fr in frames:
            out.write((base.dumps(fr) + '\n').encode('utf-8'))
        out.flush()
    return 0


def main():
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument('--expect-epoch', default='')
    ap.add_argument('--dsh-home', default='')
    ap.add_argument('--selftest', action='store_true')
    args, _unknown = ap.parse_known_args()
    if args.selftest:
        base.run_selftest()
        w = SemanticWorker('ep', '', {'provider': 'hash-pre-v1',
                                      'dimension': 64})
        view = w.embedding_view()
        assert view['enabled'] is True and view['ready'] is False
        sys.stderr.write('SEMANTIC SELFTEST OK\n')
        return 0
    cfg = load_embedding_config_from_env(args.dsh_home)
    worker = SemanticWorker(args.expect_epoch, args.dsh_home, cfg)
    return run_loop(worker)


if __name__ == '__main__':
    sys.exit(main())
