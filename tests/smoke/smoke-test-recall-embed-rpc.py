#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Real-model protocol test for worker_semantic_v1.py recall_embed RPC.

Run:
  python/bench/.venv/Scripts/python.exe -B tests/smoke/smoke-test-recall-embed-rpc.py
Uses --dsh-home "" (zero disk writes inside worker) and cleans all temp fixtures in finally.
"""
import json
import math
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPT = os.path.join(REPO, "python", "worker_semantic_v1.py")
VENV_PY = os.path.join(REPO, "python", "bench", ".venv", "Scripts", "python.exe")
if not os.path.isfile(VENV_PY):
    VENV_PY = sys.executable

PASS = 0
FAIL = 0


def ok(cond, label):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  ok - " + label, flush=True)
    else:
        FAIL += 1
        print("  FAIL - " + label, flush=True)


def l2_norm(vec):
    return math.sqrt(sum(float(x) * float(x) for x in vec))


def cos_sim(a, b):
    num = sum(float(x) * float(y) for x, y in zip(a, b))
    na = l2_norm(a)
    nb = l2_norm(b)
    return num / (na * nb) if na and nb else 0.0


class WorkerProc:
    def __init__(self, with_model=True, tmp_cfg=None):
        self.epoch = "wk_pre_recall_embed_" + uuid.uuid4().hex[:16]
        env = dict(os.environ)
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["TOKENIZERS_PARALLELISM"] = "false"
        env["HF_HUB_OFFLINE"] = "1"
        env["TRANSFORMERS_OFFLINE"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        if with_model and tmp_cfg:
            env["DSH_M7_EMBEDDING_CONFIG"] = tmp_cfg
        else:
            env.pop("DSH_M7_EMBEDDING_CONFIG", None)
        self.proc = subprocess.Popen(
            [VENV_PY, "-B", SCRIPT, "--expect-epoch", self.epoch, "--dsh-home", ""],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=env, bufsize=0, cwd=REPO,
        )
        self.q = queue.Queue()
        self.stderr_lines = []
        self._seq = 0
        self._t_out = threading.Thread(target=self._read_stdout, daemon=True)
        self._t_err = threading.Thread(target=self._read_stderr, daemon=True)
        self._t_out.start()
        self._t_err.start()

    def _read_stdout(self):
        try:
            while True:
                line = self.proc.stdout.readline()
                if not line:
                    break
                self.q.put(line)
        except Exception:
            pass
        finally:
            self.q.put(None)

    def _read_stderr(self):
        try:
            while True:
                line = self.proc.stderr.readline()
                if not line:
                    break
                if len(self.stderr_lines) < 200:
                    self.stderr_lines.append(line.decode("utf-8", errors="replace").rstrip())
        except Exception:
            pass

    def close(self):
        p = self.proc
        try:
            if p.stdin and not p.stdin.closed:
                try:
                    p.stdin.close()
                except Exception:
                    pass
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    p.kill()
                    p.wait(timeout=5)
        finally:
            for stream in (p.stdout, p.stderr):
                try:
                    if stream:
                        stream.close()
                except Exception:
                    pass
        assert p.poll() is not None, "worker child process was not reaped"

    def send(self, payload, ftype="recall_embed", outer_over=None):
        self._seq += 1
        rid = "req_re_" + str(self._seq) + "_" + uuid.uuid4().hex[:8]
        frame = {
            "protocolVersion": "m7_wire_pre_v1",
            "frameId": "frm_" + uuid.uuid4().hex,
            "requestId": rid,
            "workerEpoch": self.epoch,
            "type": ftype,
            "payload": payload,
            "sentAt": int(time.time() * 1000),
        }
        if outer_over:
            frame.update(outer_over)
        raw = (json.dumps(frame, ensure_ascii=False) + "\n").encode("utf-8")
        self.proc.stdin.write(raw)
        self.proc.stdin.flush()
        return rid

    def recv(self, request_id, timeout=30):
        deadline = time.monotonic() + timeout
        while True:
            remain = deadline - time.monotonic()
            if remain <= 0:
                raise TimeoutError("timeout waiting frame for " + request_id
                                   + " stderrTail=" + repr(self.stderr_lines[-10:]))
            try:
                line = self.q.get(timeout=min(remain, 1.0))
            except queue.Empty:
                if self.proc.poll() is not None:
                    raise RuntimeError("worker exited prematurely rc=" + str(self.proc.returncode)
                                       + " stderrTail=" + repr(self.stderr_lines[-10:]))
                continue
            if line is None:
                raise RuntimeError("worker stdout EOF, rc=" + str(self.proc.poll()))
            s = line.decode("utf-8", errors="replace").strip()
            if not s.startswith("{"):
                continue
            try:
                obj = json.loads(s)
            except ValueError:
                continue
            if not isinstance(obj, dict) or obj.get("protocolVersion") != "m7_wire_pre_v1":
                continue
            if obj.get("requestId") == request_id:
                return obj

    def rpc(self, payload, timeout=60, outer_over=None):
        rid = self.send(payload, "recall_embed", outer_over)
        return self.recv(rid, timeout=timeout)


def make_item(i, text, item_id=None, chunk_id=None):
    return {
        "itemId": item_id if item_id is not None else "it-" + str(i),
        "chunkId": chunk_id if chunk_id is not None else "ck-" + str(i),
        "text": text,
    }


def main():
    t_start = time.monotonic()
    tmp_dir = tempfile.mkdtemp(prefix="recall-embed-rpc-", dir="C:/Windows/Temp")
    wp = None
    wp_no_model = None
    try:
        cfg_path = os.path.join(tmp_dir, "embedding-config.json")
        cfg = {
            "provider": "bge-m3-onnx-int8-pre-v1",
            "modelDir": os.path.join(REPO, "python", "bench", "models-xenova-bge-m3-int8").replace("\\", "/"),
            "onnxFile": "onnx/model_int8.onnx",
            "dimension": 1024,
            "torchThreads": 8,
            "gpu": False,
            "activationEmitMode": "shadow",
        }
        with open(cfg_path, "w", encoding="utf-8", newline="\n") as f:
            json.dump(cfg, f, ensure_ascii=False)

        print("[0] embedder-not-ready negative path (worker without embedding config)", flush=True)
        wp_no_model = WorkerProc(with_model=False)
        fr_nm = wp_no_model.rpc({"schemaVersion": 1, "mode": "query",
                                "items": [make_item(1, "test query")]}, timeout=20)
        ok(fr_nm.get("type") == "recall_embed_result", "embedder-not-ready returns recall_embed_result frame")
        ok(fr_nm.get("payload", {}).get("ok") is False
           and fr_nm["payload"].get("errorCode") == "embedder-not-ready"
           and fr_nm["payload"].get("items") == [], "embedder-not-ready errorCode + empty items")
        wp_no_model.close()
        ok(wp_no_model.proc.poll() is not None, "no-model worker fully reaped")

        print("[1] starting real BGE-M3 ONNX int8 worker (--dsh-home empty)", flush=True)
        wp = WorkerProc(with_model=True, tmp_cfg=cfg_path)
        h_rid = wp.send({}, ftype="health")
        h_fr = wp.recv(h_rid, timeout=90)
        emb_view = (h_fr.get("payload") or {}).get("embedding") or {}
        ok(h_fr.get("type") == "health_result" and emb_view.get("provider") == "bge-m3-onnx-int8-pre-v1",
           "health_result ready with bge-m3-onnx-int8-pre-v1 provider (got " + repr(emb_view)[:160] + ")")

        print("[2] real passage + query semantic discrimination", flush=True)
        text_a = "我们采用多帧 zstd 流式解码配合游标续扫恢复历史原话"
        text_b = "今天午饭吃了西红柿炒鸡蛋味道很好"
        p_fr = wp.rpc({
            "schemaVersion": 1, "requestId": "biz-passage-001", "modelId": "bge-m3-onnx-int8-pre-v1",
            "mode": "passage", "items": [make_item(0, text_a, "a", "ck-a"), make_item(1, text_b, "b", "ck-b")],
        }, timeout=60)
        ok(p_fr.get("type") == "recall_embed_result", "passage response frame.type == recall_embed_result")
        pp = p_fr.get("payload") or {}
        ok(pp.get("ok") is True and pp.get("schemaVersion") == 1, "passage ok=True schemaVersion=1")
        ok(pp.get("requestId") == "biz-passage-001", "passage business requestId echoed")
        ok(pp.get("provider") == "bge-m3-onnx-int8-pre-v1" and pp.get("modelId") == "bge-m3-onnx-int8-pre-v1",
           "provider and modelId exact strings")
        ok(pp.get("dimension") == 1024 and pp.get("dtype") == "float32" and pp.get("normalization") == "l2"
           and pp.get("mode") == "passage" and pp.get("errors") == []
           and isinstance(pp.get("elapsedMs"), int) and not isinstance(pp.get("elapsedMs"), bool),
           "dimension/dtype/normalization/mode/errors/elapsedMs contract")
        items = pp.get("items") or []
        ok(len(items) == 2 and (items[0].get("itemId"), items[0].get("chunkId")) == ("a", "ck-a")
           and (items[1].get("itemId"), items[1].get("chunkId")) == ("b", "ck-b"),
           "items order and itemId/chunkId preserved")
        ok(len(items) == 2 and all(len(it.get("vector", [])) == 1024 for it in items),
           "each passage vector has 1024 floats")
        ok(len(items) == 2 and all(abs(l2_norm(it["vector"]) - 1.0) <= 0.001 for it in items),
           "each passage vector L2 norm within 1±0.001")

        q_fr = wp.rpc({
            "schemaVersion": 1, "modelId": "bge-m3-onnx-int8-pre-v1", "mode": "query",
            "items": [make_item(0, "多帧 zstd 解码与游标续扫是怎么实现的", "q0", "ck-q0")],
        }, timeout=60)
        qp = q_fr.get("payload") or {}
        q_rid_expected = str(q_fr.get("requestId") or "")
        ok(q_fr.get("type") == "recall_embed_result" and qp.get("ok") is True and qp.get("mode") == "query",
           "query ok=True and mode=query")
        ok(qp.get("requestId") == q_rid_expected and q_rid_expected.startswith("req_re_"),
           "query without business requestId falls back to outer frame requestId")
        q_items = qp.get("items") or []
        ok(len(q_items) == 1 and len(q_items[0].get("vector", [])) == 1024
           and abs(l2_norm(q_items[0]["vector"]) - 1.0) <= 0.001, "query vector 1024-dim and norm 1±0.001")

        if len(items) == 2 and len(q_items) == 1 and items[0].get("vector") and q_items[0].get("vector"):
            va = items[0]["vector"]
            vb = items[1]["vector"]
            vq = q_items[0]["vector"]
            ca = cos_sim(vq, va)
            cb = cos_sim(vq, vb)
            print("  cosine(query,A)=%.4f cosine(query,B)=%.4f delta=%.4f" % (ca, cb, ca - cb), flush=True)
            ok(ca > cb + 0.05, "cos(query, A) > cos(query, B) + 0.05 (real semantic quality)")
        else:
            ok(False, "cosine check precondition vectors present")

        print("[3] business negative matrix (all must be recall_embed_result, never timeout)", flush=True)
        secret_marker = "SECRET_USER_BODY_NEVER_ECHO_7f3c9"
        cases = [
            ("query 2 items -> batch-too-large",
             {"schemaVersion": 1, "mode": "query", "items": [make_item(0, "甲"), make_item(1, "乙")]},
             "batch-too-large"),
            ("passage 9 items -> batch-too-large",
             {"schemaVersion": 1, "mode": "passage", "items": [make_item(i, "短文" + str(i)) for i in range(9)]},
             "batch-too-large"),
            ("passage 0 items -> bad-schema",
             {"schemaVersion": 1, "mode": "passage", "items": []}, "bad-schema"),
            ("query 0 items -> bad-schema",
             {"schemaVersion": 1, "mode": "query", "items": []}, "bad-schema"),
            ("passage 2000 chars -> item-too-long",
             {"schemaVersion": 1, "mode": "passage", "items": [make_item(0, secret_marker + "长" * 2000)]},
             "item-too-long"),
            ("passage <=1800 chars but >480 tokens -> item-too-long",
             {"schemaVersion": 1, "mode": "passage", "items": [make_item(0, "饕餮" * 900)]},
             "item-too-long"),
            ("query >240 tokens -> item-too-long",
             {"schemaVersion": 1, "mode": "query", "items": [make_item(0, "饕餮" * 300)]},
             "item-too-long"),
            ("schemaVersion 99 -> bad-schema",
             {"schemaVersion": 99, "mode": "passage", "items": [make_item(0, "合法文本")]}, "bad-schema"),
            ("modelId other-model -> wrong-model",
             {"schemaVersion": 1, "modelId": "other-model", "mode": "passage", "items": [make_item(0, "合法文本")]},
             "wrong-model"),
            ("mode delete-everything -> bad-schema",
             {"schemaVersion": 1, "mode": "delete-everything", "items": [make_item(0, "合法文本")]}, "bad-schema"),
            ("item missing chunkId -> item-invalid",
             {"schemaVersion": 1, "mode": "passage", "items": [{"itemId": "x", "text": "合法文本"}]}, "item-invalid"),
            ("mixed valid + invalid item rejects whole batch -> item-invalid",
             {"schemaVersion": 1, "mode": "passage", "items": [make_item(0, "合法文本"), make_item(1, "")]},
             "item-invalid"),
        ]
        for label, pl, expected in cases:
            fr = wp.rpc(pl, timeout=20)
            body = fr.get("payload") or {}
            ok(fr.get("type") == "recall_embed_result" and body.get("ok") is False
               and body.get("errorCode") == expected and body.get("items") == []
               and body.get("errors") == [] and body.get("schemaVersion") == 1, label)
            dumped = json.dumps(fr, ensure_ascii=False)
            ok(secret_marker not in dumped, label + " [no user text echoed]")

        fr_non_dict = wp.rpc("not-a-dict", timeout=20)
        ok(fr_non_dict.get("type") == "error"
           and (fr_non_dict.get("payload") or {}).get("code") == "invalid-envelope",
           "payload non-dict rejected by strict envelope_shape_ok -> invalid-envelope error frame")

        fr_bad_env = wp.rpc({"schemaVersion": 1, "mode": "query", "items": [make_item(0, "x")]},
                            outer_over={"protocolVersion": "WRONG_PROTO"})
        ok(fr_bad_env.get("type") == "error"
           and (fr_bad_env.get("payload") or {}).get("code") == "invalid-envelope",
           "bad protocolVersion on recall_embed rejected with invalid-envelope error frame")

        print("[4] worker liveness after negative paths", flush=True)
        alive = wp.rpc({"schemaVersion": 1, "mode": "query",
                        "items": [make_item(0, "游标续扫恢复历史原话", "alive", "ck-alive")]}, timeout=30)
        ap = alive.get("payload") or {}
        a_items = ap.get("items") or []
        ok(alive.get("type") == "recall_embed_result" and ap.get("ok") is True
           and len(a_items) == 1 and len(a_items[0].get("vector", [])) == 1024
           and abs(l2_norm(a_items[0]["vector"]) - 1.0) <= 0.001,
           "worker still healthy after bad requests (ok=True, 1024-dim, L2 norm 1±0.001)")
        ok(wp.proc.poll() is None, "worker process still running at end of assertions")
    finally:
        if wp is not None:
            try:
                wp.close()
                ok(wp.proc.poll() is not None, "model worker terminated and reaped (no orphan)")
            except Exception as e:
                ok(False, "model worker cleanup failed: " + repr(e))
        if wp_no_model is not None and wp_no_model.proc.poll() is None:
            try:
                wp_no_model.close()
            except Exception:
                pass
        shutil.rmtree(tmp_dir, ignore_errors=True)
    print("SUMMARY PASS=%d FAIL=%d elapsedMs=%d" % (PASS, FAIL, int((time.monotonic() - t_start) * 1000)), flush=True)
    return 0 if FAIL == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
