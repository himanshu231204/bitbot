"""PyInstaller entry point for the same piped worker used in development."""

from multiprocessing import freeze_support

if __name__ == "__main__":
    freeze_support()
    from bitbot_worker.__main__ import main

    raise SystemExit(main())
