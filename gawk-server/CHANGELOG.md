# Changelog

## [0.53.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.52.0...gawk-server/v0.53.0) (2027-01-02)


### Features

* **app:** start streaming in a room without leaving it ([#1204](https://github.com/Tuhis/gawk/issues/1204)) ([95d7d18](https://github.com/Tuhis/gawk/commit/95d7d188ad1490c78e0e0e11fc676b10109f74cb))


### Bug Fixes

* **relay:** keep the cluster secret out of errors for a malformed pod address ([#1251](https://github.com/Tuhis/gawk/issues/1251)) ([3658d75](https://github.com/Tuhis/gawk/commit/3658d751cf4d0a7fd1087c6405248a63aa2074e2))

## [0.52.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.51.1...gawk-server/v0.52.0) (2026-12-30)


### Features

* **relay:** remove the room creation secret (-room-create-secret) ([#1206](https://github.com/Tuhis/gawk/issues/1206)) ([dd76fe3](https://github.com/Tuhis/gawk/commit/dd76fe341ff9efa4cd0ff11df23722ce4f327547))

## [0.51.1](https://github.com/Tuhis/gawk/compare/gawk-server/v0.51.0...gawk-server/v0.51.1) (2026-12-30)


### Bug Fixes

* **relay:** a late delete of an earlier room CR leaves the new room alone ([#1192](https://github.com/Tuhis/gawk/issues/1192)) ([3a593d7](https://github.com/Tuhis/gawk/commit/3a593d71a433d300ebe77a3160702fba053f6a84))

## [0.51.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.50.0...gawk-server/v0.51.0) (2026-12-30)


### Features

* **server:** play a demo clip's own sound with gawk-pubsim -file ([#1182](https://github.com/Tuhis/gawk/issues/1182)) ([40ed664](https://github.com/Tuhis/gawk/commit/40ed66415afcfa3f363c1bef6aecd5a2c6a5b67b))


### Bug Fixes

* **relay:** give a room a new epoch whenever its participant IDs restart ([#1189](https://github.com/Tuhis/gawk/issues/1189)) ([1176322](https://github.com/Tuhis/gawk/commit/1176322a2a794a6814703c7d151af7620171749c))
* **server:** a restarted demo stream keeps its name ([#1186](https://github.com/Tuhis/gawk/issues/1186)) ([0e628a2](https://github.com/Tuhis/gawk/commit/0e628a233ec95e68ee5ca4c46fd1c03a706e7a34))

## [0.50.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.49.1...gawk-server/v0.50.0) (2026-12-29)


### Features

* **r100:** report, block and contact in the apps ([#1114](https://github.com/Tuhis/gawk/issues/1114)) ([001d462](https://github.com/Tuhis/gawk/commit/001d462371e698a67bf139471cab96c45949e4ef))
* **server:** loop your own clip with gawk-pubsim for demo streams ([#1172](https://github.com/Tuhis/gawk/issues/1172)) ([69c5a70](https://github.com/Tuhis/gawk/commit/69c5a7021ea9e4d4d9929ee914e72134c1e31d09))


### Bug Fixes

* **relay:** popsrc reports Synced only once the first list is in its store ([#1166](https://github.com/Tuhis/gawk/issues/1166)) ([1a74f19](https://github.com/Tuhis/gawk/commit/1a74f19f08796c394dd3f9a2b08b9383166e2bfd)), refs [#1159](https://github.com/Tuhis/gawk/issues/1159)

## [0.49.1](https://github.com/Tuhis/gawk/compare/gawk-server/v0.49.0...gawk-server/v0.49.1) (2026-12-29)


### Bug Fixes

* **relay:** admit a returning PoP broadcaster, and serve a single-pod home's PoPs fully ([#1085](https://github.com/Tuhis/gawk/issues/1085)) ([9aebb72](https://github.com/Tuhis/gawk/commit/9aebb722d2449c0624356b9cca3da1ddfadc591b))
* **relay:** adopt a room once per pod, keep a re-homed room's CR, let a full room swap a share ([#1084](https://github.com/Tuhis/gawk/issues/1084)) ([2183674](https://github.com/Tuhis/gawk/commit/218367491a066987c7a9a3fcf33968ba09df8253))
* **relay:** close a camera's publisher with 4000 when two callers end it at once ([#1108](https://github.com/Tuhis/gawk/issues/1108)) ([f98994e](https://github.com/Tuhis/gawk/commit/f98994eaa94cf8d49a59e6bb63a22802738fddfe))
* **relay:** count only real broadcasts against -max-broadcasts, and six more hub bugs ([#1082](https://github.com/Tuhis/gawk/issues/1082)) ([6413c96](https://github.com/Tuhis/gawk/commit/6413c96021bab92e1e612d46f4893fd5676db126))
* **relay:** keep a knocker's address out of the errors logged beside the room ([#1107](https://github.com/Tuhis/gawk/issues/1107)) ([a0ce43d](https://github.com/Tuhis/gawk/commit/a0ce43d6503ea7754fd7ea728d30e940c31c05ad))
* **relay:** keep a lease's grace stamp and drain release when another write races them ([#1097](https://github.com/Tuhis/gawk/issues/1097)) ([ab2d172](https://github.com/Tuhis/gawk/commit/ab2d17235d7d899108e1c6cb7f3650276519b76c))
* **relay:** keep a lifted ban from overtaking a newer one on a PoP's link ([#1111](https://github.com/Tuhis/gawk/issues/1111)) ([1a5e75d](https://github.com/Tuhis/gawk/commit/1a5e75d12108f78055e5398d6677394ae118a8b0))
* **relay:** keep a room's status writes in order, a PoP guest's close code, and no adopted room without a lease ([#1095](https://github.com/Tuhis/gawk/issues/1095)) ([a972b70](https://github.com/Tuhis/gawk/commit/a972b7031de8fb85ce669d40e131f299428b7ebd))

## [0.49.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.48.1...gawk-server/v0.49.0) (2026-12-17)


### Features

* **android:** Android app, emulator phase (R96 phase E) ([#1000](https://github.com/Tuhis/gawk/issues/1000)) ([b17a3da](https://github.com/Tuhis/gawk/commit/b17a3da5f31e3b830125eeb319f09d7778056023))


### Bug Fixes

* **admin:** move apiextensions-apiserver to v0.38.0 with client-go ([a19f2f3](https://github.com/Tuhis/gawk/commit/a19f2f3823d4f87df81838980ed1244648bfacc2))
* **server:** claim the origin lease before deposing a publisher ([#1015](https://github.com/Tuhis/gawk/issues/1015)) ([30c6b9f](https://github.com/Tuhis/gawk/commit/30c6b9fb2b4826f9c94ea6288e8e6f558fb8e4c0))
* **server:** replace relay test sleeps with event gates and fix the two races they hid ([#1016](https://github.com/Tuhis/gawk/issues/1016)) ([009f9aa](https://github.com/Tuhis/gawk/commit/009f9aadc542eb8ff0ad0f50e6128b83a2b4d700))
* **server:** subscribe the PoP hello refresh before the link dials ([4587ea3](https://github.com/Tuhis/gawk/commit/4587ea381effb6bd2e4d289eb7ebebbd4fa012b3))

## [0.48.1](https://github.com/Tuhis/gawk/compare/gawk-server/v0.48.0...gawk-server/v0.48.1) (2026-12-10)


### Bug Fixes

* **server:** a DVR viewer at the live edge no longer skips a GOP's last frame ([#988](https://github.com/Tuhis/gawk/issues/988)) ([0187818](https://github.com/Tuhis/gawk/commit/01878183e5a444983d229b8d23661ec0e304f191))
* **server:** a late spec refresh no longer recreates a room whose lease was lost ([#976](https://github.com/Tuhis/gawk/issues/976)) ([b9a77e5](https://github.com/Tuhis/gawk/commit/b9a77e50e63f1b240373b7fa7237ab4ecae82c42))
* **server:** ten relay bugs from the architecture review, and the refactors that came with them ([#968](https://github.com/Tuhis/gawk/issues/968)) ([46dba00](https://github.com/Tuhis/gawk/commit/46dba0069dc0774d24ee1fbd2cbc72d2f4d182ff))

## [0.48.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.47.1...gawk-server/v0.48.0) (2026-12-08)


### Features

* **r97:** ask to join a call, and share from the desktop app as you ([#965](https://github.com/Tuhis/gawk/issues/965)) ([3c57b08](https://github.com/Tuhis/gawk/commit/3c57b08991c0450581705a60168fab058ac4fb5b))


### Bug Fixes

* two CI flakes that were real races (PoP hello refresh, telemetry URL push) ([#967](https://github.com/Tuhis/gawk/issues/967)) ([93b15a5](https://github.com/Tuhis/gawk/commit/93b15a5ded6a37ecbfd542c382ea7df9f873a316))

## [0.47.1](https://github.com/Tuhis/gawk/compare/gawk-server/v0.47.0...gawk-server/v0.47.1) (2026-12-07)


### Bug Fixes

* **relay:** pass the home's close code through a room proxy whose stream ended first ([#958](https://github.com/Tuhis/gawk/issues/958)) ([ffdd891](https://github.com/Tuhis/gawk/commit/ffdd8914bd7a52e8635a1cab5b9bbfb15e6066b6))

## [0.47.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.46.0...gawk-server/v0.47.0) (2026-12-07)


### Features

* **r93:** calls in telemetry, asked first ([#942](https://github.com/Tuhis/gawk/issues/942)) ([b2c450d](https://github.com/Tuhis/gawk/commit/b2c450d4631bd06c0f7aa35047dea4fd458e1a3b))

## [0.46.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.45.0...gawk-server/v0.46.0) (2026-12-06)


### Features

* **relay:** log camera ticket requests and refusals ([#935](https://github.com/Tuhis/gawk/issues/935)) ([d69d7c9](https://github.com/Tuhis/gawk/commit/d69d7c93d428c383e93738c13c3d23914846e4f0))

## [0.45.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.44.1...gawk-server/v0.45.0) (2026-12-06)


### Features

* **r91:** calls: a room with cameras is a call ([#932](https://github.com/Tuhis/gawk/issues/932)) ([a4468b1](https://github.com/Tuhis/gawk/commit/a4468b1622631e9a109eeb2b5e90d8553325bc5a))

## [0.44.1](https://github.com/Tuhis/gawk/compare/gawk-server/v0.44.0...gawk-server/v0.44.1) (2026-11-30)


### Bug Fixes

* **relay:** don't lose a PoP Pair issued while its link is dialling ([#882](https://github.com/Tuhis/gawk/issues/882)) ([14178df](https://github.com/Tuhis/gawk/commit/14178df231fb70736a5c2dfe06f0043ae7bcf8ab))
* **relay:** retire a lingered-out edge pull atomically with its hub ([#877](https://github.com/Tuhis/gawk/issues/877)) ([ebf1d35](https://github.com/Tuhis/gawk/commit/ebf1d3569e3e1f409a89445f4386ee3149b52078))

## [0.44.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.43.0...gawk-server/v0.44.0) (2026-11-29)


### Features

* cameras in a room (R89, CM0–CM8) ([#875](https://github.com/Tuhis/gawk/issues/875)) ([1766519](https://github.com/Tuhis/gawk/commit/1766519d260e3255b5a975ecb1bcb5f2808d5ad3))

## [0.43.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.42.0...gawk-server/v0.43.0) (2026-11-28)


### Features

* **r74:** the PoP rows the agent can close (PP0 harness, PP8/PP9 labs, PP11 in e2e-cluster, the native switch) ([#850](https://github.com/Tuhis/gawk/issues/850)) ([e645bfb](https://github.com/Tuhis/gawk/commit/e645bfba4b42b58c80447aa4a75dd0d13be8d511))

## [0.42.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.41.1...gawk-server/v0.42.0) (2026-11-20)


### Features

* **relay:** striped deep-buffer delivery (R87) ([#814](https://github.com/Tuhis/gawk/issues/814)) ([caf1213](https://github.com/Tuhis/gawk/commit/caf1213fd1d8776f5250cb1e0499a070b47537d6))

## [0.41.1](https://github.com/Tuhis/gawk/compare/gawk-server/v0.41.0...gawk-server/v0.41.1) (2026-11-15)


### Bug Fixes

* **server:** cache the public /statusz snapshot for one second ([#782](https://github.com/Tuhis/gawk/issues/782)) ([ed75e98](https://github.com/Tuhis/gawk/commit/ed75e9829b0f24367418011bb804bfe958eca440))

## [0.41.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.40.0...gawk-server/v0.41.0) (2026-11-10)


### Features

* **relay:** ingest the browser's keyframe carriers (R84 BR1) ([#764](https://github.com/Tuhis/gawk/issues/764)) ([86cddb9](https://github.com/Tuhis/gawk/commit/86cddb9f4322a89bf59e3f0aa49a4d912c348eab))


### Bug Fixes

* **relay:** record the telemetry session ID before sending the hello ([#719](https://github.com/Tuhis/gawk/issues/719)) ([730c7ae](https://github.com/Tuhis/gawk/commit/730c7aec3620e803f2ce4b7a29df4b9e87f676d6))
* **relay:** tell a viewer refused for capacity that the stream is full (4018/4019) ([#728](https://github.com/Tuhis/gawk/issues/728)) ([139555c](https://github.com/Tuhis/gawk/commit/139555c6ab8b34879431c08b36a6099abd2075f6))
* **relay:** tell a wedged viewer its video cannot be delivered ([#729](https://github.com/Tuhis/gawk/issues/729)) ([2c91622](https://github.com/Tuhis/gawk/commit/2c916223eebc76f67c706c1d36ae6a778344d55a))

## [0.40.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.39.0...gawk-server/v0.40.0) (2026-11-05)


### Features

* **relay:** key a striped viewer's sessions to their owner in /statusz (R36) ([#714](https://github.com/Tuhis/gawk/issues/714)) ([cd44d05](https://github.com/Tuhis/gawk/commit/cd44d0534bdd219e9290c1708a62e275c7165c7e))

## [0.39.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.38.0...gawk-server/v0.39.0) (2026-11-02)


### Features

* **r33:** WHIP ingest for OBS through gawk-whip-gateway (WG1–WG9) ([#688](https://github.com/Tuhis/gawk/issues/688)) ([f9c5f6a](https://github.com/Tuhis/gawk/commit/f9c5f6a8b7f2279c808e66f20b7141ceeeaa48d0))

## [0.38.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.37.0...gawk-server/v0.38.0) (2026-10-26)


### Features

* **r79:** room voice through a Mumble bridge (MV0–MV7) ([#595](https://github.com/Tuhis/gawk/issues/595)) ([33a4a4f](https://github.com/Tuhis/gawk/commit/33a4a4f904f79937ebddb6e0a06f3df4d12f7ba8))
* **relay:** stop ends the broadcast for viewers at once (R78) ([#568](https://github.com/Tuhis/gawk/issues/568)) ([2143db6](https://github.com/Tuhis/gawk/commit/2143db67e492e9e492301bf5002781dbed4311ea))


### Bug Fixes

* **relay:** send each viewer datagram from one pooled buffer in the vendored quic-go ([#569](https://github.com/Tuhis/gawk/issues/569)) ([516249f](https://github.com/Tuhis/gawk/commit/516249f8b6a9dd4a8af045e3bb48c679ff622f24))

## [0.37.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.36.0...gawk-server/v0.37.0) (2026-10-24)


### Features

* **r76:** broadcaster memory telemetry, a telemetry audit and PoP telemetry (R77) ([#563](https://github.com/Tuhis/gawk/issues/563)) ([61d93d3](https://github.com/Tuhis/gawk/commit/61d93d3e67517d7687dff97d3ad0f289b535a1fa))


### Bug Fixes

* **relay:** batch equal-size datagram packets with GSO in the vendored quic-go ([#565](https://github.com/Tuhis/gawk/issues/565)) ([f843d3d](https://github.com/Tuhis/gawk/commit/f843d3d8e8f4f65bf95ac0b17a51ddeaa847fb5a))
* **relay:** grant pops/status update, the verb the PoP status writer uses ([#558](https://github.com/Tuhis/gawk/issues/558)) ([ca74bbc](https://github.com/Tuhis/gawk/commit/ca74bbc9db0963f708fc1011a6cc79b06c1ba97c))
* **relay:** keep a party broadcast on the wall when it joins a room ([#562](https://github.com/Tuhis/gawk/issues/562)) ([566e344](https://github.com/Tuhis/gawk/commit/566e344b6e98dd5d98f1ae801f75c85f46b51c89))

## [0.36.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.35.0...gawk-server/v0.36.0) (2026-10-23)


### Features

* **r74:** PoP relays, a one-click LAN relay that federates with the home fleet ([#553](https://github.com/Tuhis/gawk/issues/553)) ([a60eac9](https://github.com/Tuhis/gawk/commit/a60eac9cfd0d189d451c1e13c48a923317209b8c))

## [0.35.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.34.0...gawk-server/v0.35.0) (2026-10-22)


### Features

* **relay:** accept the broadcaster's uplink carriers (R73 RU1) ([#538](https://github.com/Tuhis/gawk/issues/538)) ([9b25269](https://github.com/Tuhis/gawk/commit/9b25269d8798c32028efe4ab84d336ca02e7926b))


### Bug Fixes

* **relay:** hold a datagram burst in quic-go's connection queue too (R73 RU2) ([#550](https://github.com/Tuhis/gawk/issues/550)) ([f4b5de2](https://github.com/Tuhis/gawk/commit/f4b5de2feb784235e7d9784289fcfa9a466a17b4))
* **relay:** serve parity to Smoother and Most stable viewers (R73 RU8) ([#535](https://github.com/Tuhis/gawk/issues/535)) ([e34ce64](https://github.com/Tuhis/gawk/commit/e34ce64ba8361dba6faf79b3a1bba2e77a2be344))
* **relay:** stop dropping publisher datagram bursts in quic-go's 32-deep queue (R73 RU2) ([#536](https://github.com/Tuhis/gawk/issues/536)) ([67ede08](https://github.com/Tuhis/gawk/commit/67ede0886663edc6a5c5500808f68a8640550f65))
* **telemetry:** see leg-A loss in frames and stop blaming leg B for it (R73 RU0) ([#539](https://github.com/Tuhis/gawk/issues/539)) ([d32a506](https://github.com/Tuhis/gawk/commit/d32a506a75b4e8b7732653618e46206a8b28629e))

## [0.34.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.33.0...gawk-server/v0.34.0) (2026-10-15)


### Features

* **admin:** name the fired labels in content-flag summaries ([#511](https://github.com/Tuhis/gawk/issues/511)) ([d2f1e66](https://github.com/Tuhis/gawk/commit/d2f1e6614f4eb3fc213c16d1030e2c7b29e40935))
* **r70:** broadcast moderation timeline (MT1–MT6) ([#507](https://github.com/Tuhis/gawk/issues/507)) ([25a0768](https://github.com/Tuhis/gawk/commit/25a0768bde09aeed9eea0d788bd218a6724da36f))

## [0.33.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.32.1...gawk-server/v0.33.0) (2026-10-14)


### Features

* **r40:** automatic content flagging — gawk-sampler, content flags and the screening notice (CF0–CF8) ([#500](https://github.com/Tuhis/gawk/issues/500)) ([99cf6d4](https://github.com/Tuhis/gawk/commit/99cf6d41c07803f7d5ce60716b1f7f99ba6be560))

## [0.32.1](https://github.com/Tuhis/gawk/compare/gawk-server/v0.32.0...gawk-server/v0.32.1) (2026-10-12)


### Bug Fixes

* **server:** a superseded renew loop no longer reports the lease lost ([#491](https://github.com/Tuhis/gawk/issues/491)) ([950cc31](https://github.com/Tuhis/gawk/commit/950cc310aa4eae74479809f54a1aa003f9908919))
* **server:** dvr_resyncs_total no longer goes backwards and is emitted relay-wide ([#489](https://github.com/Tuhis/gawk/issues/489)) ([f768360](https://github.com/Tuhis/gawk/commit/f768360cd79f5971399b366b9610a5111e1160c1))
* **server:** the per-IP rate limiter evicts idle buckets ([#487](https://github.com/Tuhis/gawk/issues/487)) ([0bd02ac](https://github.com/Tuhis/gawk/commit/0bd02ac57449a66811e813af82b23fcd491973ec))

## [0.32.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.31.0...gawk-server/v0.32.0) (2026-10-07)


### Features

* **ios:** R68 — the iOS app UX redesign (IX1–IX9) ([#475](https://github.com/Tuhis/gawk/issues/475)) ([a34495b](https://github.com/Tuhis/gawk/commit/a34495be592438b22929ee12a10c91d807940f81))
* **server:** app=ios in the client-identity vocabulary (R65 IO7) ([#460](https://github.com/Tuhis/gawk/issues/460)) ([66cc985](https://github.com/Tuhis/gawk/commit/66cc98588f53875a45f0ca82b9fdbfc7edbc8f0c))

## [0.31.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.30.1...gawk-server/v0.31.0) (2026-10-04)


### Features

* **telemetry:** OIDC for the telemetry read surface (R53) ([#453](https://github.com/Tuhis/gawk/issues/453)) ([ac68ad1](https://github.com/Tuhis/gawk/commit/ac68ad12ab4e680c5df325368f3fab564c1affd1))

## [0.30.1](https://github.com/Tuhis/gawk/compare/gawk-server/v0.30.0...gawk-server/v0.30.1) (2026-10-01)


### Bug Fixes

* **server:** a proxied room participant who leaves a quiet room leaves the home's roster ([#420](https://github.com/Tuhis/gawk/issues/420)) ([3e1795b](https://github.com/Tuhis/gawk/commit/3e1795b8bb03b10a7bfad1333ba832a312063e15))

## [0.30.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.29.1...gawk-server/v0.30.0) (2026-09-29)


### Features

* **admin:** rooms read API, rooms-reader role and opt-in room activity webhooks (R49) ([#388](https://github.com/Tuhis/gawk/issues/388)) ([0c134c1](https://github.com/Tuhis/gawk/commit/0c134c1f7e0c77df890a9ff218e21591e9ce0aa9))
* **r59:** usage and capacity metrics for the gawk.ioio.fi dashboard ([#387](https://github.com/Tuhis/gawk/issues/387)) ([cb9d188](https://github.com/Tuhis/gawk/commit/cb9d1884a19092b38213bf6edeec5cad2c3805d4))

## [0.29.1](https://github.com/Tuhis/gawk/compare/gawk-server/v0.29.0...gawk-server/v0.29.1) (2026-09-27)


### Bug Fixes

* **r57:** close codes Chrome can read, and rooms that end cleanly ([#375](https://github.com/Tuhis/gawk/issues/375)) ([41fef4d](https://github.com/Tuhis/gawk/commit/41fef4d1ce6d7864c21d04e29dd27324bf24dfde))
* **server:** an edge that ends on its origin's 4006 counts the kill ([#379](https://github.com/Tuhis/gawk/issues/379)) ([6292144](https://github.com/Tuhis/gawk/commit/6292144cc5bc4a58b442330d8cb4bbae3c17e20b))

## [0.29.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.28.1...gawk-server/v0.29.0) (2026-09-23)


### Features

* **events:** name broadcasts and rooms in cleartext in every event ([#348](https://github.com/Tuhis/gawk/issues/348)) ([cd82ee0](https://github.com/Tuhis/gawk/commit/cd82ee0586286681b8c8f65a8740de0ee33d66e0))

## [0.28.1](https://github.com/Tuhis/gawk/compare/gawk-server/v0.28.0...gawk-server/v0.28.1) (2026-09-21)


### Bug Fixes

* **eventbus:** never abandon a configured bus, and render maxBytes as an integer ([#334](https://github.com/Tuhis/gawk/issues/334)) ([16059b9](https://github.com/Tuhis/gawk/commit/16059b915956e6752f1691c27750c4a4ba01c8cc))
* **server:** keep a room lease when the informer replays an older view ([#338](https://github.com/Tuhis/gawk/issues/338)) ([0dc9936](https://github.com/Tuhis/gawk/commit/0dc9936812b6f3fe02332ad33a477c3643a2e3d6))
* **server:** report a ban as 4006 when it lands on the takeover path ([#343](https://github.com/Tuhis/gawk/issues/343)) ([d1de05b](https://github.com/Tuhis/gawk/commit/d1de05bd94a48d2b4f82db1fc9c9d4f0e894c412))
* **server:** restore Safari/WebKit viewers — quic-go v0.62.0 + WT flow-control SETTINGS ([#342](https://github.com/Tuhis/gawk/issues/342)) ([ce63ec6](https://github.com/Tuhis/gawk/commit/ce63ec6442242611ded40301340e4475619b5377))

## [0.28.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.27.0...gawk-server/v0.28.0) (2026-09-20)


### Features

* **admin:** R51 — event contract: CloudEvents, JSON Schema, AsyncAPI, Standard Webhooks ([#327](https://github.com/Tuhis/gawk/issues/327)) ([b4ed483](https://github.com/Tuhis/gawk/commit/b4ed483449759a7339c644fe5c41e8dd5ecc575b))
* **server:** R50 — relay event bus over NATS JetStream ([#329](https://github.com/Tuhis/gawk/issues/329)) ([921770d](https://github.com/Tuhis/gawk/commit/921770d7a362b647a8385b9810951a1239623541))

## [0.27.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.26.0...gawk-server/v0.27.0) (2026-09-10)


### Features

* **r42:** rooms — multi-POV rooms over unchanged broadcasts (RM1–RM9) ([#302](https://github.com/Tuhis/gawk/issues/302)) ([e666f74](https://github.com/Tuhis/gawk/commit/e666f741d0b22624b9313b88d4dece022890200b))

## [0.26.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.25.0...gawk-server/v0.26.0) (2026-08-31)


### Features

* **r39:** admin portal for moderation ([#280](https://github.com/Tuhis/gawk/issues/280)) ([054d70b](https://github.com/Tuhis/gawk/commit/054d70b859ee98475654e6f6ea960b51e38b10af))

## [0.25.0](https://github.com/Tuhis/gawk/compare/gawk-server/v0.24.1...gawk-server/v0.25.0) (2026-08-19)


### Features

* **dev:** local development stack — docker compose up (R38) ([#261](https://github.com/Tuhis/gawk/issues/261)) ([831c6f8](https://github.com/Tuhis/gawk/commit/831c6f84c138816d28a8e9f50a5ccd7b219d9be9))


### Bug Fixes

* reap orphaned stripe legs via viewer-owned session groups and a liveness lease ([#259](https://github.com/Tuhis/gawk/issues/259)) ([dae116e](https://github.com/Tuhis/gawk/commit/dae116e87a41ce90992d56d11a1e9c77c0ef32c6))

## [0.24.1](https://github.com/Tuhis/gawk/compare/gawk-server-v0.24.0...gawk-server/v0.24.1) (2026-08-02)


### Bug Fixes

* ship license notices with distributed artifacts, and doc/manifest license fixes ([#233](https://github.com/Tuhis/gawk/issues/233)) ([dae3de5](https://github.com/Tuhis/gawk/commit/dae3de5b295f31de8112d6a8debb90043fbf1195))

## [0.24.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.23.0...gawk-server-v0.24.0) (2026-07-31)


### Features

* R34 native Windows broadcaster — WB0–WB8 ([#208](https://github.com/Tuhis/gawk/issues/208)) ([ec20a50](https://github.com/Tuhis/gawk/commit/ec20a5051ec78781fcfd285eea97e108deeef318))

## [0.23.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.22.0...gawk-server-v0.23.0) (2026-07-29)


### Features

* **r30:** striped delivery — ST2–ST6 (wire, relay legs, viewer transport, controller, observability) ([#191](https://github.com/Tuhis/gawk/issues/191)) ([bf8db99](https://github.com/Tuhis/gawk/commit/bf8db99d901e8b4e47c69c8283b9f1bbfface44e))


### Bug Fixes

* **r30:** expiry fold loses parity/stripe totals; cluster-assert multi-broadcast ([#196](https://github.com/Tuhis/gawk/issues/196)) ([9f7b9c2](https://github.com/Tuhis/gawk/commit/9f7b9c2b589e36d8ae610baacc558972c9230903))

## [0.22.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.21.1...gawk-server-v0.22.0) (2026-07-28)


### Features

* **r29:** forward parity for live-edge delivery ([#175](https://github.com/Tuhis/gawk/issues/175)) ([9bca5d9](https://github.com/Tuhis/gawk/commit/9bca5d9a7a080e4fa9c51733fbc16231b4f84555))


### Bug Fixes

* **r29:** forward every parity symbol across the origin/edge cascade ([#179](https://github.com/Tuhis/gawk/issues/179)) ([12cac66](https://github.com/Tuhis/gawk/commit/12cac664104b8d96bc4d0ca3e978ddcad09cd140))

## [0.21.1](https://github.com/Tuhis/gawk/compare/gawk-server-v0.21.0...gawk-server-v0.21.1) (2026-07-27)


### Bug Fixes

* give reliable viewers' audio its own carrier, and make the native broadcaster visible to telemetry ([#173](https://github.com/Tuhis/gawk/issues/173)) ([0758d66](https://github.com/Tuhis/gawk/commit/0758d668948a12e287428f4037dc32e9ba822595))

## [0.21.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.20.3...gawk-server-v0.21.0) (2026-07-26)


### Features

* **r28:** advanced diagnostics & telemetry (docs/33 TM1–TM8) ([#151](https://github.com/Tuhis/gawk/issues/151)) ([034ad97](https://github.com/Tuhis/gawk/commit/034ad97496918c21a6f9242b3f9b291461436088))

## [0.20.3](https://github.com/Tuhis/gawk/compare/gawk-server-v0.20.2...gawk-server-v0.20.3) (2026-07-26)


### Bug Fixes

* **r21:** recover a wedged Deep-buffer viewer in ~6 s instead of 31 ([#146](https://github.com/Tuhis/gawk/issues/146)) ([2ac53ca](https://github.com/Tuhis/gawk/commit/2ac53caf3f42a7b56c4e46ec7f1edfb0bc0ae9c1))

## [0.20.2](https://github.com/Tuhis/gawk/compare/gawk-server-v0.20.1...gawk-server-v0.20.2) (2026-07-24)


### Bug Fixes

* **viewer:** re-anchor audio when the video presentation schedule shifts ([#125](https://github.com/Tuhis/gawk/issues/125)) ([bcbf342](https://github.com/Tuhis/gawk/commit/bcbf3420c85dcc5a355e209c9f88a6802048c197))

## [0.20.1](https://github.com/Tuhis/gawk/compare/gawk-server-v0.20.0...gawk-server-v0.20.1) (2026-07-23)


### Bug Fixes

* stop sending DVR subscribers a second, live keyframe timeline ([#112](https://github.com/Tuhis/gawk/issues/112)) ([7de0d18](https://github.com/Tuhis/gawk/commit/7de0d18f1bcb9fc55e75c3da1dbf1ff32a399cb0))

## [0.20.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.19.3...gawk-server-v0.20.0) (2026-07-23)


### Features

* relay DVR ring so resilient viewers ride out dropouts (R21) ([#111](https://github.com/Tuhis/gawk/issues/111)) ([b92de77](https://github.com/Tuhis/gawk/commit/b92de77f8a2e9fbeaf22a05a112d89e89cdf88b5))


### Bug Fixes

* **viewer:** recover from a dead session instead of freezing forever ([ba58c1e](https://github.com/Tuhis/gawk/commit/ba58c1eb51d9477f02707610d2480803e466f569))

## [0.19.3](https://github.com/Tuhis/gawk/compare/gawk-server-v0.19.2...gawk-server-v0.19.3) (2026-07-22)


### Bug Fixes

* **relay:** bound a stalled carrier record to one GOP, not the keyframe timeout ([#102](https://github.com/Tuhis/gawk/issues/102)) ([ee9d4ff](https://github.com/Tuhis/gawk/commit/ee9d4ff56d63a6f9b26b4c1f23b356a06bd6ff8d))
* **relay:** drop oldest, not newest, on reliable carrier queue overflow ([#104](https://github.com/Tuhis/gawk/issues/104)) ([0e4cacc](https://github.com/Tuhis/gawk/commit/0e4cacc3af8adc084b5b4648c6f0c142eae82b40))
* **relay:** give resilient-mode queue overflow its own drop reason ([#100](https://github.com/Tuhis/gawk/issues/100)) ([eeaeda2](https://github.com/Tuhis/gawk/commit/eeaeda2a2f4ff5b6f745b67590bf80cd89112ebd))
* **relay:** stop charging the egress cap for carrier records that are dropped ([#103](https://github.com/Tuhis/gawk/issues/103)) ([e316723](https://github.com/Tuhis/gawk/commit/e3167234398ada331ed834b68d5367621fa1c131))

## [0.19.2](https://github.com/Tuhis/gawk/compare/gawk-server-v0.19.1...gawk-server-v0.19.2) (2026-07-21)


### Bug Fixes

* recover viewers whose keyframe delivery stalls (Safari freeze) ([#90](https://github.com/Tuhis/gawk/issues/90)) ([8db98a6](https://github.com/Tuhis/gawk/commit/8db98a6cb1196506e4b87e50ee8526fcd19fd6d2))

## [0.19.1](https://github.com/Tuhis/gawk/compare/gawk-server-v0.19.0...gawk-server-v0.19.1) (2026-07-21)


### Bug Fixes

* trigger release ([f568e11](https://github.com/Tuhis/gawk/commit/f568e11b05048056d3633165fb9131c8bd54d28d))

## [0.19.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.18.0...gawk-server-v0.19.0) (2026-07-19)


### Features

* **r15:** system audio — Opus over datagrams (experimental) ([#64](https://github.com/Tuhis/gawk/issues/64)) ([8cefcb7](https://github.com/Tuhis/gawk/commit/8cefcb73b63f442c41a5b05421a99426feda4ee5))

## [0.18.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.17.0...gawk-server-v0.18.0) (2026-07-18)


### Features

* **gawk-server:** origin-only gawk_broadcast_viewers_global gauge (R18 Y6) ([1855bc8](https://github.com/Tuhis/gawk/commit/1855bc8618f261f8af1d8f48ded07d70b367c48f))
* **gawk-server:** pinnable service.nodePort + cluster-mode E2E on kind (R20 Z3) ([1a5cef2](https://github.com/Tuhis/gawk/commit/1a5cef2b078b0ccf83075aebbfc11cb50cf7d051))
* **gawk-server:** viewer-count pump, publisher push + cluster aggregation (R18 Y2+Y3) ([f7e496d](https://github.com/Tuhis/gawk/commit/f7e496d75db757a4afe8e1b16ffd567432f197e3))
* **wire:** TypeViewerCount 0x0B datagram in all three mirrors (R18 Y1) ([938ce28](https://github.com/Tuhis/gawk/commit/938ce2882c708530873c6ea7a79017f4387bf2f8))

## [0.17.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.16.3...gawk-server-v0.17.0) (2026-07-18)


### Features

* resilient viewer mode — reliable carrier delivery + extended buffering (R19 X2–X5) ([#55](https://github.com/Tuhis/gawk/issues/55)) ([e02bf19](https://github.com/Tuhis/gawk/commit/e02bf194d44fe7fd77cd262ac87b979cb95b9a1c))

## [0.16.3](https://github.com/Tuhis/gawk/compare/gawk-server-v0.16.2...gawk-server-v0.16.3) (2026-07-18)


### Bug Fixes

* **gawk-server:** honor the internal edge origin on internal routes — no allowlist entry, no implicit 200 on rejected upgrades ([a37f82f](https://github.com/Tuhis/gawk/commit/a37f82f45fee1faff6489a5f8a7b3d3c45fb0d71))
* **gawk-server:** token-bearing reclaim supersedes a zombie publisher instead of 409ing ([#53](https://github.com/Tuhis/gawk/issues/53)) ([a20fa67](https://github.com/Tuhis/gawk/commit/a20fa6712e2976c0fb32e27650ac82fae768a8c0))

## [0.16.2](https://github.com/Tuhis/gawk/compare/gawk-server-v0.16.1...gawk-server-v0.16.2) (2026-07-18)


### Bug Fixes

* hardcode Origin header for internal edge connections ([d626e85](https://github.com/Tuhis/gawk/commit/d626e85f049bbc3d55ebba4ff931551b3c8be73f))

## [0.16.1](https://github.com/Tuhis/gawk/compare/gawk-server-v0.16.0...gawk-server-v0.16.1) (2026-07-18)


### Bug Fixes

* **gawk-server:** lowercase Lease names — uppercase broadcast IDs failed API validation on the first on-cluster mint ([af6aa28](https://github.com/Tuhis/gawk/commit/af6aa28361663321331fb198a9b298de40545931))

## [0.16.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.15.0...gawk-server-v0.16.0) (2026-07-17)


### Features

* **gawk-broadcast:** native Linux broadcaster with hardware encode (R14 V0–V7) ([#44](https://github.com/Tuhis/gawk/issues/44)) ([69e764c](https://github.com/Tuhis/gawk/commit/69e764cfcdbc3d186c6d09b5da24a758f16ccdd5))
* **gawk-server:** expose externalTrafficPolicy and pod anti-affinity in the chart ([8817f28](https://github.com/Tuhis/gawk/commit/8817f2819626edd4acd36cfed5901bcab009d482))
* relay scale-out & high availability — R17 W1–W6 ([#47](https://github.com/Tuhis/gawk/issues/47)) ([73045cd](https://github.com/Tuhis/gawk/commit/73045cd3790a8793c5bf45db159de969a041bca9))


### Bug Fixes

* **gawk-broadcast:** dispatch relay server messages by wire type and carry the R17 resume token — webtransport-go delivers server uni streams in nondeterministic order (docs/22 finding 9), and every /publish/{id} claim now needs the token, persisted as lastResumeToken. ([73045cd](https://github.com/Tuhis/gawk/commit/73045cd3790a8793c5bf45db159de969a041bca9))

## [0.15.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.14.1...gawk-server-v0.15.0) (2026-07-14)


### Features

* viewer live-edge measurement + opt-in smoothed playout (R5 Q1-Q3) ([449104e](https://github.com/Tuhis/gawk/commit/449104e3a58d3b85f83353e0d0f429cc61624efc))

## [0.14.1](https://github.com/Tuhis/gawk/compare/gawk-server-v0.14.0...gawk-server-v0.14.1) (2026-07-14)


### Bug Fixes

* cover real keyframe latency in reorder wait + evict zombie subscribers (R10 field findings) ([92e3ef9](https://github.com/Tuhis/gawk/commit/92e3ef99311560befe981f2fba531d8ac68d0bc4))

## [0.14.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.13.0...gawk-server-v0.14.0) (2026-07-14)


### Features

* observability & metrics — Prometheus ops endpoint + client funnel stats (R9, M1-M7) ([43a1035](https://github.com/Tuhis/gawk/commit/43a1035318c9ac1ce8c7de976ebff205dea4d383))

## [0.13.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.12.0...gawk-server-v0.13.0) (2026-07-14)


### Features

* reliable keyframes over WebTransport uni streams (R8, S1-S5+S7) ([a522ec7](https://github.com/Tuhis/gawk/commit/a522ec71dd9db815a1fb49dcf55afbad37568ce1))

## [0.12.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.11.0...gawk-server-v0.12.0) (2026-07-14)


### Features

* log request origin when a connection is blocked ([f14eb9b](https://github.com/Tuhis/gawk/commit/f14eb9b8fc2ef0a84d1e56200a0818017acd97c2))

## [0.11.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.10.1...gawk-server-v0.11.0) (2026-07-13)


### Features

* **media:** increase default capture resolution to 4K and chunk cap to 3000 ([789fa6b](https://github.com/Tuhis/gawk/commit/789fa6b9f89e21c892dd01384a1f1ca35ac2cddb))

## [0.10.1](https://github.com/Tuhis/gawk/compare/gawk-server-v0.10.0...gawk-server-v0.10.1) (2026-07-13)


### Bug Fixes

* disable sysctl initContainer by default ([80a2fd6](https://github.com/Tuhis/gawk/commit/80a2fd690877d6c774dc85b7efc4b339add02d08))

## [0.10.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.9.1...gawk-server-v0.10.0) (2026-07-13)


### Features

* add privileged sysctl initContainer for UDP buffer tuning ([e181f2e](https://github.com/Tuhis/gawk/commit/e181f2e4bbe084132c739e4b927d4b79c3ff91d6))
* add publishSecretKeyRef to Helm chart for secure secrets ([7cfeb7d](https://github.com/Tuhis/gawk/commit/7cfeb7d4b829103d7199bbd56220c3062735a7ea))
* implement R2 hardening limits, access control, and bandwidth drops ([7cd4824](https://github.com/Tuhis/gawk/commit/7cd4824bedb6c0e45f9c5507e168adf39cacbaee))


### Bug Fixes

* wire R2 hardening limits into production and fix review findings ([8f67538](https://github.com/Tuhis/gawk/commit/8f6753867ca7525fc096add67b28f9296f788052))

## [0.9.1](https://github.com/Tuhis/gawk/compare/gawk-server-v0.9.0...gawk-server-v0.9.1) (2026-07-12)


### Bug Fixes

* harden R1 failure paths, close-code handling, and GC stats ([b7d8f58](https://github.com/Tuhis/gawk/commit/b7d8f583a92da4e8588252fae95c935dafa4d460))

## [0.9.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.8.0...gawk-server-v0.9.0) (2026-07-12)


### Features

* implement R1 multi-broadcaster support (E-G) ([b8eb374](https://github.com/Tuhis/gawk/commit/b8eb374eceaf1891b7e2bc726fd692d81ab1a25b))

## [0.8.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.7.0...gawk-server-v0.8.0) (2026-07-12)


### Features

* **gawk-echo:** add -origin flag for targets with an origin allowlist ([7ce77b9](https://github.com/Tuhis/gawk/commit/7ce77b9d985281557f4067653f3ba986b1f4482b))


### Bug Fixes

* guard test log buffer with a mutex to fix data race ([f10032f](https://github.com/Tuhis/gawk/commit/f10032fdbe03ebf57c0603f96de312b3c0c65630))

## [0.7.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.6.1...gawk-server-v0.7.0) (2026-07-12)


### Features

* add GAWK_QUIET_PROBE_LOGS to suppress loopback echo probe spam ([fd61f8c](https://github.com/Tuhis/gawk/commit/fd61f8c1c63c3f8895cea2cbdf51f74c984f88ae))

## [0.6.1](https://github.com/Tuhis/gawk/compare/gawk-server-v0.6.0...gawk-server-v0.6.1) (2026-07-12)


### Bug Fixes

* bypass Origin allowlist for loopback probe requests ([69ef281](https://github.com/Tuhis/gawk/commit/69ef281cf5ef18f6480be49e0f702934a8cbbf0c))

## [0.6.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.5.0...gawk-server-v0.6.0) (2026-07-12)


### Features

* restructure Helm chart dirs to deploy/charts/&lt;chart-name&gt; ([39ef8fe](https://github.com/Tuhis/gawk/commit/39ef8fe96d6df9c5fbf4e3b4d01c526565ea8a0c))

## [0.5.0](https://github.com/Tuhis/gawk/compare/gawk-server-v0.4.0...gawk-server-v0.5.0) (2026-07-12)


### Features

* add gawk-echo CLI probe for testing a live server without a browser ([7b68a54](https://github.com/Tuhis/gawk/commit/7b68a5405a431183fe450bbe739cea75f7e3ffb3))
* milestone C fan-out — hub hardening, restart-safe caches, /statusz (C1–C3) ([f0ff02c](https://github.com/Tuhis/gawk/commit/f0ff02cce9ba3437724dbfa4148df9f3bfb8a53d))
* milestone D — resilience, packaging, and CI/CD (D1–D4) ([3311ae2](https://github.com/Tuhis/gawk/commit/3311ae2b4164faaf3808a13dc01cdbafca7d7fa4))
* relay hub + publish/subscribe routes (B2, B3) ([72d311c](https://github.com/Tuhis/gawk/commit/72d311c1cbced3d4d3bdc2c52d512ae46df5aec7))
* scaffold gawk-server relay — milestone A + wire format (B1) ([b07c153](https://github.com/Tuhis/gawk/commit/b07c1534c514e899960a13690421a3af3a74e083))


### Bug Fixes

* cap dev cert span to 14 days incl. clock-skew backdate; A5 verified ([52e0f21](https://github.com/Tuhis/gawk/commit/52e0f210c1fd77e426ddeb75ab8dc29f47d7f152))
