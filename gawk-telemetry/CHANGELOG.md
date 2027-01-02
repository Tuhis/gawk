# Changelog

## [1.25.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.25.0...gawk-telemetry/v1.25.1) (2027-01-02)


### Bug Fixes

* **telemetry:** keep non-ASCII names intact in the fields list ([#1252](https://github.com/Tuhis/gawk/issues/1252)) ([c714d8c](https://github.com/Tuhis/gawk/commit/c714d8c2037aee32f9aacd38f09eafebd37371df))

## [1.25.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.24.2...gawk-telemetry/v1.25.0) (2026-12-30)


### Features

* **telemetry:** count dropped batches in /metrics and remove the 2026-11 history repair ([#1179](https://github.com/Tuhis/gawk/issues/1179)) ([3ef9637](https://github.com/Tuhis/gawk/commit/3ef963721f0305f70bf3d0cb810af3f59c3e6766))

## [1.24.2](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.24.1...gawk-telemetry/v1.24.2) (2026-12-29)


### Bug Fixes

* **telemetry:** keep the SQL console up when a query returns no rows ([#1174](https://github.com/Tuhis/gawk/issues/1174)) ([7ad996e](https://github.com/Tuhis/gawk/commit/7ad996eb7a522ffadb619e5310bfc781021c411f))

## [1.24.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.24.0...gawk-telemetry/v1.24.1) (2026-12-29)


### Bug Fixes

* **telemetry:** keep storing a session after a failed write ([#1150](https://github.com/Tuhis/gawk/issues/1150)) ([e0ca7d4](https://github.com/Tuhis/gawk/commit/e0ca7d469f83405acfcad32d79a1f1c9bf278e17))

## [1.24.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.23.1...gawk-telemetry/v1.24.0) (2026-12-17)


### Features

* **android:** Android app, emulator phase (R96 phase E) ([#1000](https://github.com/Tuhis/gawk/issues/1000)) ([b17a3da](https://github.com/Tuhis/gawk/commit/b17a3da5f31e3b830125eeb319f09d7778056023))


### Bug Fixes

* **admin:** move apiextensions-apiserver to v0.38.0 with client-go ([a19f2f3](https://github.com/Tuhis/gawk/commit/a19f2f3823d4f87df81838980ed1244648bfacc2))
* **server:** subscribe the PoP hello refresh before the link dials ([4587ea3](https://github.com/Tuhis/gawk/commit/4587ea381effb6bd2e4d289eb7ebebbd4fa012b3))
* **telemetry:** count a dropped KindAny stats field once; raise telemetry coverage and floors ([#1005](https://github.com/Tuhis/gawk/issues/1005)) ([5978c67](https://github.com/Tuhis/gawk/commit/5978c67913c091005c2fee37213213e44e9fa2c8))

## [1.23.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.23.0...gawk-telemetry/v1.23.1) (2026-12-08)


### Bug Fixes

* two CI flakes that were real races (PoP hello refresh, telemetry URL push) ([#967](https://github.com/Tuhis/gawk/issues/967)) ([93b15a5](https://github.com/Tuhis/gawk/commit/93b15a5ded6a37ecbfd542c382ea7df9f873a316))

## [1.23.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.22.1...gawk-telemetry/v1.23.0) (2026-12-07)


### Features

* **r93:** calls in telemetry, asked first ([#942](https://github.com/Tuhis/gawk/issues/942)) ([b2c450d](https://github.com/Tuhis/gawk/commit/b2c450d4631bd06c0f7aa35047dea4fd458e1a3b))

## [1.22.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.22.0...gawk-telemetry/v1.22.1) (2026-11-29)


### Bug Fixes

* **telemetry:** make list tools usable from Claude Code and stop diagnose mis-caveating broadcasters ([#876](https://github.com/Tuhis/gawk/issues/876)) ([360ca34](https://github.com/Tuhis/gawk/commit/360ca34b9115846b60d1638893b5290fd6e2ec02))

## [1.22.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.21.0...gawk-telemetry/v1.22.0) (2026-11-28)


### Features

* **telemetry:** draw a viewer's reconnects as one participant ([#868](https://github.com/Tuhis/gawk/issues/868)) ([8bba2ac](https://github.com/Tuhis/gawk/commit/8bba2acc206d6939abfc06d4675a2b8c0665c088))

## [1.21.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.20.0...gawk-telemetry/v1.21.0) (2026-11-28)


### Features

* **gawk-telemetry:** show the viewer's chosen playback preset on its lane ([#866](https://github.com/Tuhis/gawk/issues/866)) ([f1a0da6](https://github.com/Tuhis/gawk/commit/f1a0da6c5165c913cf076c8b09ed089c714fa6c6))

## [1.20.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.19.1...gawk-telemetry/v1.20.0) (2026-11-20)


### Features

* **relay:** striped deep-buffer delivery (R87) ([#814](https://github.com/Tuhis/gawk/issues/814)) ([caf1213](https://github.com/Tuhis/gawk/commit/caf1213fd1d8776f5250cb1e0499a070b47537d6))

## [1.19.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.19.0...gawk-telemetry/v1.19.1) (2026-11-15)


### Bug Fixes

* **telemetry:** confine the SQL console to the data directory ([#783](https://github.com/Tuhis/gawk/issues/783)) ([01f657a](https://github.com/Tuhis/gawk/commit/01f657a8915241ba16d8c2569e49210e8c855f42))

## [1.19.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.18.0...gawk-telemetry/v1.19.0) (2026-11-10)


### Features

* **app:** send a browser broadcast's GOPs behind their keyframes, opt-in (R84 BR2, BR3) ([#765](https://github.com/Tuhis/gawk/issues/765)) ([e2daea0](https://github.com/Tuhis/gawk/commit/e2daea00ad32e31dedb8fdf51611fd58cc714e08))


### Bug Fixes

* **telemetry:** stop counting a pod that no longer carries the broadcast ([#716](https://github.com/Tuhis/gawk/issues/716)) ([a8b9c76](https://github.com/Tuhis/gawk/commit/a8b9c76ac583fd0342e8f5eaee8ce44b9d73ca91))
* **telemetry:** type the broadcaster's pipelineFallbackReason ([#743](https://github.com/Tuhis/gawk/issues/743)) ([94cf051](https://github.com/Tuhis/gawk/commit/94cf05157f4e9d745e3a17292b251e4331dcbcc4))

## [1.18.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.17.0...gawk-telemetry/v1.18.0) (2026-11-05)


### Features

* **telemetry:** facelift the dashboard and attribute stripe legs (R36) ([#715](https://github.com/Tuhis/gawk/issues/715)) ([3243741](https://github.com/Tuhis/gawk/commit/32437418165e9a93c91c0dba668db76d0304fabf))

## [1.17.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.16.0...gawk-telemetry/v1.17.0) (2026-11-05)


### Features

* **telemetry:** ask in English above the SQL console (R82 NQ1–NQ4) ([#706](https://github.com/Tuhis/gawk/issues/706)) ([af9a8a1](https://github.com/Tuhis/gawk/commit/af9a8a15ed4812fa9c9064e13222f4fef0f0fdf3))


### Bug Fixes

* **broadcast-desktop:** show the upload warning on a full uplink under BBR (R75) ([#711](https://github.com/Tuhis/gawk/issues/711)) ([75291af](https://github.com/Tuhis/gawk/commit/75291af0dc4f5f651535b346f97fb0a3b2508d73))

## [1.16.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.15.0...gawk-telemetry/v1.16.0) (2026-11-04)


### Features

* **whip-gateway:** per-session broadcaster telemetry and a 60 ms reorder floor (WG11) ([#699](https://github.com/Tuhis/gawk/issues/699)) ([9eb49b6](https://github.com/Tuhis/gawk/commit/9eb49b6d2662be61afca34538e80e89535e5e598))

## [1.15.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.14.2...gawk-telemetry/v1.15.0) (2026-11-02)


### Features

* **r33:** WHIP ingest for OBS through gawk-whip-gateway (WG1–WG9) ([#688](https://github.com/Tuhis/gawk/issues/688)) ([f9c5f6a](https://github.com/Tuhis/gawk/commit/f9c5f6a8b7f2279c808e66f20b7141ceeeaa48d0))


### Bug Fixes

* **telemetry:** answer NaN, ±Inf and MAP results from the SQL worker ([#679](https://github.com/Tuhis/gawk/issues/679)) ([80aaa1e](https://github.com/Tuhis/gawk/commit/80aaa1eb250ae299aacb7287082964898901962b))

## [1.14.2](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.14.1...gawk-telemetry/v1.14.2) (2026-11-01)


### Bug Fixes

* **telemetry:** repair poisoned latency and stripe-leg history, and guard both ([#669](https://github.com/Tuhis/gawk/issues/669)) ([8d08161](https://github.com/Tuhis/gawk/commit/8d081618115546aeeb6fbc6db36e945d514b25b6))
* **telemetry:** stop counting R30 stripe legs as viewers ([#657](https://github.com/Tuhis/gawk/issues/657)) ([4e42204](https://github.com/Tuhis/gawk/commit/4e42204d608474a036e19e23c60e8651963355a6))

## [1.14.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.14.0...gawk-telemetry/v1.14.1) (2026-10-26)


### Bug Fixes

* **telemetry:** carry bool fields on the timeline as 0/1 ([#584](https://github.com/Tuhis/gawk/issues/584)) ([85e3b70](https://github.com/Tuhis/gawk/commit/85e3b70edf9c3cac8c094ea68fc1126dc649c322))
* **telemetry:** learn the SQL views' columns instead of sniffing every file per query ([#599](https://github.com/Tuhis/gawk/issues/599)) ([e76130c](https://github.com/Tuhis/gawk/commit/e76130c9702ef19c58ef6b7d0e3b5082bafb0ee4))
* **telemetry:** say the list tools cover finished sessions only ([#583](https://github.com/Tuhis/gawk/issues/583)) ([541ac24](https://github.com/Tuhis/gawk/commit/541ac24dbd3672a56020eaa99d5f3c2398b98fd5))

## [1.14.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.13.0...gawk-telemetry/v1.14.0) (2026-10-24)


### Features

* **r76:** broadcaster memory telemetry, a telemetry audit and PoP telemetry (R77) ([#563](https://github.com/Tuhis/gawk/issues/563)) ([61d93d3](https://github.com/Tuhis/gawk/commit/61d93d3e67517d7687dff97d3ad0f289b535a1fa))


### Bug Fixes

* **telemetry:** keep the SQL console when its view catalogue is slow to build ([#560](https://github.com/Tuhis/gawk/issues/560)) ([e8a78cc](https://github.com/Tuhis/gawk/commit/e8a78ccdad1347a25af98cf5e714de78a5a32160))

## [1.13.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.12.1...gawk-telemetry/v1.13.0) (2026-10-22)


### Features

* **broadcast-desktop:** reliable uplink delivery and BBR behind settings (R73 RU3–RU5) ([#541](https://github.com/Tuhis/gawk/issues/541)) ([e3b7208](https://github.com/Tuhis/gawk/commit/e3b720842b971d4bdcab19fddce26e61a0ab7e73))


### Bug Fixes

* **app:** drop stale frames instead of queueing a slow uplink without bound (R73 RU9) ([#537](https://github.com/Tuhis/gawk/issues/537)) ([d4073de](https://github.com/Tuhis/gawk/commit/d4073decc86726d8c13747aa0bd3885b4514bbaf))
* **telemetry:** see leg-A loss in frames and stop blaming leg B for it (R73 RU0) ([#539](https://github.com/Tuhis/gawk/issues/539)) ([d32a506](https://github.com/Tuhis/gawk/commit/d32a506a75b4e8b7732653618e46206a8b28629e))

## [1.12.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.12.0...gawk-telemetry/v1.12.1) (2026-10-12)


### Bug Fixes

* **telemetry:** carry each relay observation once per scrape round ([#488](https://github.com/Tuhis/gawk/issues/488)) ([73e3c39](https://github.com/Tuhis/gawk/commit/73e3c395e488c077135161f93ebca9734b2f6848))

## [1.12.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.11.0...gawk-telemetry/v1.12.0) (2026-10-07)


### Features

* **server:** app=ios in the client-identity vocabulary (R65 IO7) ([#460](https://github.com/Tuhis/gawk/issues/460)) ([66cc985](https://github.com/Tuhis/gawk/commit/66cc98588f53875a45f0ca82b9fdbfc7edbc8f0c))

## [1.11.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.10.1...gawk-telemetry/v1.11.0) (2026-10-04)


### Features

* **telemetry:** OIDC for the telemetry read surface (R53) ([#453](https://github.com/Tuhis/gawk/issues/453)) ([ac68ad1](https://github.com/Tuhis/gawk/commit/ac68ad12ab4e680c5df325368f3fab564c1affd1))

## [1.10.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.10.0...gawk-telemetry/v1.10.1) (2026-09-30)


### Bug Fixes

* **telemetry:** run each SQL query in a short-lived worker process ([#412](https://github.com/Tuhis/gawk/issues/412)) ([f0f7ab8](https://github.com/Tuhis/gawk/commit/f0f7ab8ab2eaf7281da1bbd9827a2ffd0e7ce61f))

## [1.10.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.9.0...gawk-telemetry/v1.10.0) (2026-09-29)


### Features

* **broadcast-desktop:** notice Wi-Fi packet loss on macOS and point at the AWDL fix (R55 WU3) ([#396](https://github.com/Tuhis/gawk/issues/396)) ([23d37e7](https://github.com/Tuhis/gawk/commit/23d37e784882932d41a1d209320dad0fab7f74f7))

## [1.9.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.8.0...gawk-telemetry/v1.9.0) (2026-09-23)


### Features

* **telemetry:** keep the SQL console answering, and alert when it does not ([#350](https://github.com/Tuhis/gawk/issues/350)) ([ac23ff1](https://github.com/Tuhis/gawk/commit/ac23ff19b2ecc6ee9668224fbfeb35257e9762c7))

## [1.8.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.7.0...gawk-telemetry/v1.8.0) (2026-09-20)


### Features

* **server:** R50 — relay event bus over NATS JetStream ([#329](https://github.com/Tuhis/gawk/issues/329)) ([921770d](https://github.com/Tuhis/gawk/commit/921770d7a362b647a8385b9810951a1239623541))

## [1.7.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry/v1.6.2...gawk-telemetry/v1.7.0) (2026-09-10)


### Features

* **r42:** rooms — multi-POV rooms over unchanged broadcasts (RM1–RM9) ([#302](https://github.com/Tuhis/gawk/issues/302)) ([e666f74](https://github.com/Tuhis/gawk/commit/e666f741d0b22624b9313b88d4dece022890200b))

## [1.6.2](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.6.1...gawk-telemetry/v1.6.2) (2026-08-02)


### Bug Fixes

* ship license notices with distributed artifacts, and doc/manifest license fixes ([#233](https://github.com/Tuhis/gawk/issues/233)) ([dae3de5](https://github.com/Tuhis/gawk/commit/dae3de5b295f31de8112d6a8debb90043fbf1195))

## [1.6.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.6.0...gawk-telemetry-v1.6.1) (2026-08-01)


### Bug Fixes

* **broadcast:** rebuild capture that dies mid-broadcast instead of ending it ([#223](https://github.com/Tuhis/gawk/issues/223)) ([ffc1bcd](https://github.com/Tuhis/gawk/commit/ffc1bcdb44feff2317e2d1c6725c2f42dada6ccb))

## [1.6.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.5.1...gawk-telemetry-v1.6.0) (2026-08-01)


### Features

* **r35:** single-app sharing (window + app audio) on Linux ([#220](https://github.com/Tuhis/gawk/issues/220)) ([2222127](https://github.com/Tuhis/gawk/commit/22221272575ec492badb2233825e4505d8439a52))

## [1.5.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.5.0...gawk-telemetry-v1.5.1) (2026-07-30)


### Bug Fixes

* **telemetry:** the image built green and could not start ([#206](https://github.com/Tuhis/gawk/issues/206)) ([f2ef1a5](https://github.com/Tuhis/gawk/commit/f2ef1a5dc7230195d978480d3ff73152e2bf4d8f))

## [1.5.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.4.0...gawk-telemetry-v1.5.0) (2026-07-29)


### Features

* **telemetry:** R31 — telemetry UI v2, a purpose-built diagnosis SPA ([#205](https://github.com/Tuhis/gawk/issues/205)) ([0fad139](https://github.com/Tuhis/gawk/commit/0fad1397b13c27242282ef2cfcdf03ccecc10542))

## [1.4.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.3.1...gawk-telemetry-v1.4.0) (2026-07-29)


### Features

* **r30:** large-frame e2e fixture + striped browser passes; fix recovery-raced phantom frames ([#194](https://github.com/Tuhis/gawk/issues/194)) ([d135f74](https://github.com/Tuhis/gawk/commit/d135f7438e49cfe2881c727cc566ba73eb9ebecd))
* **r30:** striped delivery — ST2–ST6 (wire, relay legs, viewer transport, controller, observability) ([#191](https://github.com/Tuhis/gawk/issues/191)) ([bf8db99](https://github.com/Tuhis/gawk/commit/bf8db99d901e8b4e47c69c8283b9f1bbfface44e))

## [1.3.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.3.0...gawk-telemetry-v1.3.1) (2026-07-28)


### Bug Fixes

* **r29:** stop the datagram-buffer gate claiming a fix Firefox cannot take ([#182](https://github.com/Tuhis/gawk/issues/182)) ([96fc4bc](https://github.com/Tuhis/gawk/commit/96fc4bce9f29fa6ac4ae2efee1e7108008e62135))

## [1.3.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.2.2...gawk-telemetry-v1.3.0) (2026-07-28)


### Features

* **r29:** forward parity for live-edge delivery ([#175](https://github.com/Tuhis/gawk/issues/175)) ([9bca5d9](https://github.com/Tuhis/gawk/commit/9bca5d9a7a080e4fa9c51733fbc16231b4f84555))

## [1.2.2](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.2.1...gawk-telemetry-v1.2.2) (2026-07-27)


### Bug Fixes

* give reliable viewers' audio its own carrier, and make the native broadcaster visible to telemetry ([#173](https://github.com/Tuhis/gawk/issues/173)) ([0758d66](https://github.com/Tuhis/gawk/commit/0758d668948a12e287428f4037dc32e9ba822595))

## [1.2.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.2.0...gawk-telemetry-v1.2.1) (2026-07-27)


### Bug Fixes

* **r28:** stop a broadcast appearing in Live and Recently ended at once ([#171](https://github.com/Tuhis/gawk/issues/171)) ([6a0ae02](https://github.com/Tuhis/gawk/commit/6a0ae028e04bf25a39e066a701ac4c93b29ac5a1))

## [1.2.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.1.1...gawk-telemetry-v1.2.0) (2026-07-27)


### Features

* **r28:** rebuild the telemetry dashboard as a React SPA ([#164](https://github.com/Tuhis/gawk/issues/164)) ([be07726](https://github.com/Tuhis/gawk/commit/be0772635e19750556eab6901817f74c2b52cd59))
* **r28:** report tab visibility, and stop it polluting the rollup ([#166](https://github.com/Tuhis/gawk/issues/166)) ([7115f82](https://github.com/Tuhis/gawk/commit/7115f82310194ef691b792921b60d9322ebe4e92))

## [1.1.1](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.1.0...gawk-telemetry-v1.1.1) (2026-07-27)


### Bug Fixes

* **r28:** repair the live view's broadcaster half, and let an operator read it ([#161](https://github.com/Tuhis/gawk/issues/161)) ([b1f9441](https://github.com/Tuhis/gawk/commit/b1f9441f180e16f5b9ab6b9b1b20bcb0bcbc1a01))

## [1.1.0](https://github.com/Tuhis/gawk/compare/gawk-telemetry-v1.0.0...gawk-telemetry-v1.1.0) (2026-07-27)


### Features

* **r28:** detect the dips a median hides (docs/33 D16, TM10) ([#158](https://github.com/Tuhis/gawk/issues/158)) ([19df933](https://github.com/Tuhis/gawk/commit/19df93323bd94a4df2da765e52c21125725395f8))


### Bug Fixes

* **r28:** give the fact-inventory guard its teeth back, and let acceleration narrow a shortfall (docs/33 D17) ([#160](https://github.com/Tuhis/gawk/issues/160)) ([787003a](https://github.com/Tuhis/gawk/commit/787003a86259e51f53dbd91b27da3de4943cacd8))

## 1.0.0 (2026-07-26)


### Features

* **r28:** advanced diagnostics & telemetry (docs/33 TM1–TM8) ([#151](https://github.com/Tuhis/gawk/issues/151)) ([034ad97](https://github.com/Tuhis/gawk/commit/034ad97496918c21a6f9242b3f9b291461436088))


### Bug Fixes

* trigger release ([f568e11](https://github.com/Tuhis/gawk/commit/f568e11b05048056d3633165fb9131c8bd54d28d))
