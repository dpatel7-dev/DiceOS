#!/usr/bin/env python3
"""The old name of Prism, DiceOS's helper (it was called diced before 2.9.3).

Computers that updated from an older DiceOS start it by this name until their service file catches
up (Prism puts the new one in place itself, and so does the next update), and older updates check
that a download has this file. It just runs Prism."""
import os
import runpy
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
runpy.run_path(os.path.join(HERE, 'prism.py'), run_name='__main__')
