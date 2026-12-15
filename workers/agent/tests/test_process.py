"""Run the worker as Electron main will: a child process speaking NDJSON."""

import json
import os
import subprocess
import sys
import unittest

from bitbot_worker import protocol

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
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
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


if __name__ == "__main__":
    unittest.main()
