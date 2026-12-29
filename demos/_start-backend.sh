#!/usr/bin/env bash
# Demo launcher: set token then start backend.
export SCREENPILOT_TOKEN=test123
export SCREENPILOT_PORT=17860
exec "D:/software/nvm/v20.19.6/node.exe" "D:/project/ai-computer/backend/src/index.js"
