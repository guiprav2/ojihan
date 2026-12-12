// SPDX-License-Identifier: ISC
// Copyright (c) 2025-2026 Vessel Software. Part of the Webfoundry runtime.
let ui = JSON.parse((await (await fetch(`${rootPrefix}/wf.uiconfig.json`)).text()));
export default ui;
