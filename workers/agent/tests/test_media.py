"""The loopback media channel, over a real socket."""

import asyncio
import contextlib
import io
import struct
import unittest

from bitbot_worker import media


class MediaServerTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.audio: list[bytes] = []
        self.frames: list[tuple[str, bytes]] = []

        async def on_audio(pcm):
            self.audio.append(pcm)

        async def on_frame(frame_id, jpeg):
            self.frames.append((frame_id, jpeg))

        self.server = media.MediaServer(on_audio, on_frame)
        await self.server.start()

    async def asyncTearDown(self):
        await self.server.close()

    async def connect(self, token: str | None = None):
        reader, writer = await asyncio.open_connection("127.0.0.1", self.server.port)
        writer.write(media.encode_record(media.HELLO, (token or self.server.token).encode()))
        await writer.drain()
        return reader, writer

    async def assert_closed_by_server(self, reader):
        # A server that closes with unread input may reset the connection.
        try:
            data = await asyncio.wait_for(reader.read(), 2)
        except ConnectionError:
            return
        self.assertEqual(data, b"")

    async def settle(self, predicate):
        for _ in range(200):
            if predicate():
                return
            await asyncio.sleep(0.005)
        self.fail("condition not reached")

    def test_server_listens_on_loopback_with_a_fresh_token(self):
        self.assertEqual(self.server._server.sockets[0].getsockname()[0], "127.0.0.1")
        self.assertRegex(self.server.token, r"^[0-9a-f]{32}$")
        other = media.MediaServer(None, None)
        self.assertNotEqual(other.token, self.server.token)

    async def test_audio_and_frames_reach_the_worker(self):
        _, writer = await self.connect()
        await asyncio.wait_for(self.server.connected.wait(), 2)
        writer.write(media.encode_record(media.AUDIO_IN, b"\x01\x02" * 1600))
        writer.write(media.encode_record(media.FRAME, media.encode_tagged("f-9", b"\xff\xd8jpeg")))
        await writer.drain()
        await self.settle(lambda: self.audio and self.frames)
        self.assertEqual(self.audio, [b"\x01\x02" * 1600])
        self.assertEqual(self.frames, [("f-9", b"\xff\xd8jpeg")])
        writer.close()

    async def test_model_audio_goes_back_tagged_with_its_task(self):
        reader, writer = await self.connect()
        await asyncio.wait_for(self.server.connected.wait(), 2)
        self.assertTrue(self.server.send_audio_out("t-1", b"\x00" * 480))
        kind, body = await asyncio.wait_for(media.read_record(reader), 2)
        self.assertEqual(kind, media.AUDIO_OUT)
        self.assertEqual(media.decode_tagged(body), ("t-1", b"\x00" * 480))
        writer.close()

    async def test_wrong_token_is_dropped(self):
        reader, writer = await self.connect(token="0" * 32)
        await self.assert_closed_by_server(reader)
        self.assertFalse(self.server.connected.is_set())
        self.assertFalse(self.server.send_audio_out("t-1", b"\x00"))
        writer.close()

    async def test_second_client_is_refused_while_one_is_connected(self):
        _, first = await self.connect()
        await asyncio.wait_for(self.server.connected.wait(), 2)
        reader, second = await self.connect()
        await self.assert_closed_by_server(reader)
        self.assertTrue(self.server.connected.is_set())
        first.close()
        second.close()

    async def test_oversized_record_closes_the_channel(self):
        reader, writer = await self.connect()
        await asyncio.wait_for(self.server.connected.wait(), 2)
        writer.write(struct.pack(">BI", media.AUDIO_IN, media.MAX_BODY + 1))
        await writer.drain()
        await self.assert_closed_by_server(reader)
        await self.settle(lambda: not self.server.connected.is_set())
        self.assertEqual(self.audio, [])
        writer.close()

    async def assert_new_client_works(self):
        await self.settle(lambda: not self.server.connected.is_set())
        _, writer = await self.connect()
        await asyncio.wait_for(self.server.connected.wait(), 2)
        writer.write(media.encode_record(media.AUDIO_IN, b"\x07\x08"))
        await writer.drain()
        await self.settle(lambda: self.audio)
        self.assertEqual(self.audio, [b"\x07\x08"])
        writer.close()

    async def test_unknown_record_kind_closes_the_channel_and_is_reported(self):
        reader, writer = await self.connect()
        await asyncio.wait_for(self.server.connected.wait(), 2)
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors):
            writer.write(media.encode_record(99, b"junk"))
            await writer.drain()
            await self.assert_closed_by_server(reader)
            await self.settle(lambda: not self.server.connected.is_set())
        self.assertIn("unexpected record kind 99", errors.getvalue())
        self.assertEqual((self.audio, self.frames), ([], []))
        writer.close()
        await self.assert_new_client_works()

    async def test_output_only_kind_from_the_desktop_is_rejected(self):
        reader, writer = await self.connect()
        await asyncio.wait_for(self.server.connected.wait(), 2)
        with contextlib.redirect_stderr(io.StringIO()):
            writer.write(media.encode_record(media.AUDIO_OUT, b"\x00\x01tid"))
            await writer.drain()
            await self.assert_closed_by_server(reader)
            await self.settle(lambda: not self.server.connected.is_set())
        writer.close()

    async def test_malformed_frame_tag_closes_the_channel_and_is_reported(self):
        reader, writer = await self.connect()
        await asyncio.wait_for(self.server.connected.wait(), 2)
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors):
            writer.write(media.encode_record(media.FRAME, b"\x00"))
            await writer.drain()
            await self.assert_closed_by_server(reader)
            await self.settle(lambda: not self.server.connected.is_set())
        self.assertIn("tagged record too short", errors.getvalue())
        self.assertEqual(self.frames, [])
        writer.close()

    async def test_record_cut_off_mid_body_is_dropped_and_a_new_client_is_accepted(self):
        _, writer = await self.connect()
        await asyncio.wait_for(self.server.connected.wait(), 2)
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors):
            # Header promises 3200 bytes; only 100 arrive before the socket closes.
            writer.write(struct.pack(">BI", media.AUDIO_IN, 3200) + b"\x01" * 100)
            await writer.drain()
            writer.close()
            await writer.wait_closed()
            await self.settle(lambda: not self.server.connected.is_set())
        self.assertEqual(self.audio, [])
        # A premature close is a normal disconnect, not a protocol error.
        self.assertEqual(errors.getvalue(), "")
        self.assertFalse(self.server.send_audio_out("t-1", b"\x00"))
        await self.assert_new_client_works()

    async def test_record_cut_off_inside_the_header_is_dropped_and_a_new_client_is_accepted(self):
        _, writer = await self.connect()
        await asyncio.wait_for(self.server.connected.wait(), 2)
        writer.write(struct.pack(">BI", media.AUDIO_IN, 10)[:3])
        await writer.drain()
        writer.close()
        await writer.wait_closed()
        await self.settle(lambda: not self.server.connected.is_set())
        self.assertEqual(self.audio, [])
        await self.assert_new_client_works()

    def test_tagged_records_reject_bad_tags(self):
        with self.assertRaises(media.MediaError):
            media.decode_tagged(b"\x00")
        with self.assertRaises(media.MediaError):
            media.decode_tagged(struct.pack(">H", 10) + b"abc")
        with self.assertRaises(media.MediaError):
            media.encode_tagged("", b"x")
        with self.assertRaises(media.MediaError):
            media.encode_record(media.AUDIO_IN, bytes(media.MAX_BODY + 1))


if __name__ == "__main__":
    unittest.main()
