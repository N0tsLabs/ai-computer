#!/usr/bin/env node
import * as sp from '../src/index.js'

const [, , kind = 'custom', text = '', detail = ''] = process.argv
const r = await sp.overlayEvent({ kind, text, detail })
console.log(JSON.stringify(r, null, 2))