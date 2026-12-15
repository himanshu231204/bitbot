"""Run the worker as Electron main will: a child process speaking NDJSON."""

import json
import os
import socket
import subprocess
import sys
import time
import unittest

from bitbot_worker import media, protocol

from .helpers import ROOT, SCRIPT, VALIDATOR, request

AGENT_DIR = ROOT / "workers" / "agent"


class ProcessTests(unittest.TestCase):
    def test_stdout_carries_only_valid_protocol_lines(self):
        lines = [
            protocol.encode(request("t-1", "Mic se model tak ka flow draw karo")),
            "garbage\n",
        ]
        env = {**os.environ, "PYTHONPATH": str(AGENT_DIR)}
        proc = subprocess.Popen(
            [sys.executable, "-m", "bitbot_worker", "--script", str(SCRIPT)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
        )
        assert proc.stdin and proc.stdout
        for line in lines:
            proc.stdin.write(line.encode("utf-8"))
        proc.stdin.flush()
        messages = []
        for raw in proc.stdout:
            message = json.loads(raw)
            messages.append(message)
            if message["type"] == "complete":
                break
        proc.stdin.write(protocol.encode(protocol.make("shutdown", None)).encode("utf-8"))
        proc.stdin.close()
        messages += [json.loads(raw) for raw in proc.stdout]
        self.assertEqual(proc.wait(timeout=10), 0)
        proc.stdout.close()
        proc.stderr.close()

        for message in messages:
            self.assertEqual([e.message for e in VALIDATOR.iter_errors(message)], [], message)
        types = [m["type"] for m in messages]
        self.assertEqual(types[0], "ready")
        self.assertIn("diagram_proposal", types)
        self.assertIn("error", types)  # the garbage line
        self.assertEqual(types.count("complete"), 1)

    def test_media_channel_carries_frames_in_and_speech_out(self):
        env = {**os.environ, "PYTHONPATH": str(AGENT_DIR)}
        proc = subprocess.Popen(
            [sys.executable, "-m", "bitbot_worker", "--script", str(SCRIPT)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=env,
        )
        assert proc.stdin and proc.stdout
        ready = json.loads(proc.stdout.readline())
        self.assertEqual(ready["type"], "ready")
        channel = ready["payload"]["media"]
        sock = socket.create_connection(("127.0.0.1", channel["port"]), timeout=10)
        try:
            sock.sendall(media.encode_record(media.HELLO, channel["token"].encode()))
            sock.sendall(
                media.encode_record(media.FRAME, media.encode_tagged("f-proc", b"\xff\xd8"))
            )
            time.sleep(0.5)  # the frame and the request travel on different pipes

            def send(message):
                proc.stdin.write(protocol.encode(message).encode("utf-8"))
                proc.stdin.flush()

            def until(type_):
                for raw in proc.stdout:
                    message = json.loads(raw)
                    if message["type"] == type_:
                        return message
                self.fail(f"no {type_}")

            send(request("t-1", "Mic se model tak ka flow draw karo"))
            proposal = until("diagram_proposal")
            self.assertEqual(proposal["payload"]["based_on_frame_id"], "f-proc")
            until("complete")

            send(request("t-a", "say hello"))
            until("complete")
            buffer = b""
            records = []
            while len(records) < 2:
                buffer += sock.recv(65536)
                while len(buffer) >= 5:
                    kind, length = int(buffer[0]), int.from_bytes(buffer[1:5], "big")
                    if len(buffer) < 5 + length:
                        break
                    records.append((kind, media.decode_tagged(buffer[5 : 5 + length])))
                    buffer = buffer[5 + length :]
            self.assertEqual(records, [(media.AUDIO_OUT, ("t-a", bytes(4800)))] * 2)
            send(protocol.make("shutdown", None))
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=10), 0)
        finally:
            sock.close()
            proc.stdout.close()
            if proc.poll() is None:
                proc.kill()


if __name__ == "__main__":
    unittest.main()
