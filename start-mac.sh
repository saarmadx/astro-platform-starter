#!/bin/bash
cd "$(dirname "$0")"
node -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]*1e6+v[1]*1e3+v[2]<22023004?1:0)" || { echo "Ocean Flow needs a newer Node.js. Install the latest one from https://nodejs.org and try again."; exit 1; }
echo "Checking what Ocean Flow needs (a few minutes the first time)..."
npm install --no-audit --no-fund || { echo "Installing failed. Check your internet connection and try again."; exit 1; }
(sleep 10; open http://localhost:4321/studio) &
node scripts/run.mjs
