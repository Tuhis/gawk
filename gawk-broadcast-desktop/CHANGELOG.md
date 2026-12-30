# Changelog

## [2.26.2](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.26.1...gawk-broadcast-desktop/v2.26.2) (2026-12-30)


### Bug Fixes

* **desktop:** ignore a late result from an earlier start ([#1197](https://github.com/Tuhis/gawk/issues/1197)) ([6473e40](https://github.com/Tuhis/gawk/commit/6473e40afbac9a4d31eb859d0bd001e522ec69a4))
* **desktop:** keep the AMD and Intel encoder within the upload cap ([#1196](https://github.com/Tuhis/gawk/issues/1196)) ([bdaaf6e](https://github.com/Tuhis/gawk/commit/bdaaf6e8f0b48a3afa6aee05e37ac5aa503740df))

## [2.26.1](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.26.0...gawk-broadcast-desktop/v2.26.1) (2026-12-30)


### Bug Fixes

* **desktop:** keep app sound going when another program disconnects ([#1199](https://github.com/Tuhis/gawk/issues/1199)) ([ae18337](https://github.com/Tuhis/gawk/commit/ae1833768ba7f80722023e4503a0fd98c870c4f7))

## [2.26.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.25.1...gawk-broadcast-desktop/v2.26.0) (2026-12-30)


### Features

* **desktop:** add bitrate smoothing and quality limit settings to the Linux app ([#1177](https://github.com/Tuhis/gawk/issues/1177)) ([c9f7f50](https://github.com/Tuhis/gawk/commit/c9f7f50e99eb4bb74ad8d28e582ab5e5b771df21))


### Bug Fixes

* **desktop:** keep the audio check's 8-second limit when PipeWire never connects ([#1175](https://github.com/Tuhis/gawk/issues/1175)) ([b6dce80](https://github.com/Tuhis/gawk/commit/b6dce808f9b9cfbe440a891d7982834eb7cfbaa0))
* keep viewers connected when a still screen starts moving again ([#1187](https://github.com/Tuhis/gawk/issues/1187)) ([9e65e21](https://github.com/Tuhis/gawk/commit/9e65e214ced251bf32a67134ff36f25f28759a6a))

## [2.25.1](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.25.0...gawk-broadcast-desktop/v2.25.1) (2026-12-29)


### Bug Fixes

* **desktop:** don't join old sound to new when audio capture restarts ([#1154](https://github.com/Tuhis/gawk/issues/1154)) ([aa5bab8](https://github.com/Tuhis/gawk/commit/aa5bab8c1297932c5df3b0ea65a6e109f528308d))

## [2.25.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.24.1...gawk-broadcast-desktop/v2.25.0) (2026-12-17)


### Features

* **android:** Android app, emulator phase (R96 phase E) ([#1000](https://github.com/Tuhis/gawk/issues/1000)) ([b17a3da](https://github.com/Tuhis/gawk/commit/b17a3da5f31e3b830125eeb319f09d7778056023))

## [2.24.1](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.24.0...gawk-broadcast-desktop/v2.24.1) (2026-12-10)


### Bug Fixes

* native share links name a relay other than the default fleet ([#977](https://github.com/Tuhis/gawk/issues/977)) ([f7c7959](https://github.com/Tuhis/gawk/commit/f7c79590f906352cdf6c819d8910c751682e1254))

## [2.24.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.23.0...gawk-broadcast-desktop/v2.24.0) (2026-12-08)


### Features

* **r97:** ask to join a call, and share from the desktop app as you ([#965](https://github.com/Tuhis/gawk/issues/965)) ([3c57b08](https://github.com/Tuhis/gawk/commit/3c57b08991c0450581705a60168fab058ac4fb5b))

## [2.23.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.22.0...gawk-broadcast-desktop/v2.23.0) (2026-12-07)


### Features

* **ios:** the room player joins the call — voice, cameras and R91's call (R94) ([#947](https://github.com/Tuhis/gawk/issues/947)) ([1e2a7f7](https://github.com/Tuhis/gawk/commit/1e2a7f7a874741770b08a23a84262bbfd8a251fb))


### Bug Fixes

* **broadcast-desktop:** name the shared app on the Sound line, and design R97 Ask to join ([#955](https://github.com/Tuhis/gawk/issues/955)) ([4f3e5b3](https://github.com/Tuhis/gawk/commit/4f3e5b36b8969df1bba638a9f395ea3cb658c546))

## [2.22.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.21.0...gawk-broadcast-desktop/v2.22.0) (2026-12-07)


### Features

* **r93:** calls in telemetry, asked first ([#942](https://github.com/Tuhis/gawk/issues/942)) ([b2c450d](https://github.com/Tuhis/gawk/commit/b2c450d4631bd06c0f7aa35047dea4fd458e1a3b))

## [2.21.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.20.0...gawk-broadcast-desktop/v2.21.0) (2026-12-06)


### Features

* **r91:** calls: a room with cameras is a call ([#932](https://github.com/Tuhis/gawk/issues/932)) ([a4468b1](https://github.com/Tuhis/gawk/commit/a4468b1622631e9a109eeb2b5e90d8553325bc5a))


### Bug Fixes

* **broadcast-desktop:** resample process-loopback audio instead of clicking every 10 ms ([#928](https://github.com/Tuhis/gawk/issues/928)) ([5acca73](https://github.com/Tuhis/gawk/commit/5acca73e0961d297dea2e4ada98d4ee632b1905a))

## [2.20.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.19.0...gawk-broadcast-desktop/v2.20.0) (2026-11-29)


### Features

* cameras in a room (R89, CM0–CM8) ([#875](https://github.com/Tuhis/gawk/issues/875)) ([1766519](https://github.com/Tuhis/gawk/commit/1766519d260e3255b5a975ecb1bcb5f2808d5ad3))

## [2.19.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.18.0...gawk-broadcast-desktop/v2.19.0) (2026-11-28)


### Features

* **r74:** the PoP rows the agent can close (PP0 harness, PP8/PP9 labs, PP11 in e2e-cluster, the native switch) ([#850](https://github.com/Tuhis/gawk/issues/850)) ([e645bfb](https://github.com/Tuhis/gawk/commit/e645bfba4b42b58c80447aa4a75dd0d13be8d511))

## [2.18.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.17.0...gawk-broadcast-desktop/v2.18.0) (2026-11-20)


### Features

* **relay:** striped deep-buffer delivery (R87) ([#814](https://github.com/Tuhis/gawk/issues/814)) ([caf1213](https://github.com/Tuhis/gawk/commit/caf1213fd1d8776f5250cb1e0499a070b47537d6))

## [2.17.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.16.1...gawk-broadcast-desktop/v2.17.0) (2026-11-19)


### Features

* **broadcast-desktop:** remember the window's position on macOS ([#813](https://github.com/Tuhis/gawk/issues/813)) ([adb3632](https://github.com/Tuhis/gawk/commit/adb36322e855ab2b08e8b43aeee3acf1e65caaac))
* **broadcast-desktop:** remember the window's position on Windows ([#811](https://github.com/Tuhis/gawk/issues/811)) ([e877325](https://github.com/Tuhis/gawk/commit/e8773252e2b67c9918c6217a7ebfa366b50c1a1d))

## [2.16.1](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.16.0...gawk-broadcast-desktop/v2.16.1) (2026-11-15)


### Bug Fixes

* **broadcast-desktop:** take ureq 3.5.2 and pass the update size limit straight through ([#778](https://github.com/Tuhis/gawk/issues/778)) ([f00cd0d](https://github.com/Tuhis/gawk/commit/f00cd0d71654d9215bf83995c268b72807bb96ee))

## [2.16.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.15.0...gawk-broadcast-desktop/v2.16.0) (2026-11-10)


### Features

* **relay:** ingest the browser's keyframe carriers (R84 BR1) ([#764](https://github.com/Tuhis/gawk/issues/764)) ([86cddb9](https://github.com/Tuhis/gawk/commit/86cddb9f4322a89bf59e3f0aa49a4d912c348eab))


### Bug Fixes

* **relay:** tell a viewer refused for capacity that the stream is full (4018/4019) ([#728](https://github.com/Tuhis/gawk/issues/728)) ([139555c](https://github.com/Tuhis/gawk/commit/139555c6ab8b34879431c08b36a6099abd2075f6))
* **relay:** tell a wedged viewer its video cannot be delivered ([#729](https://github.com/Tuhis/gawk/issues/729)) ([2c91622](https://github.com/Tuhis/gawk/commit/2c916223eebc76f67c706c1d36ae6a778344d55a))

## [2.15.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.14.1...gawk-broadcast-desktop/v2.15.0) (2026-11-05)


### Features

* **broadcast-desktop:** make Reliable the default uplink delivery (R73) ([#712](https://github.com/Tuhis/gawk/issues/712)) ([7fc677a](https://github.com/Tuhis/gawk/commit/7fc677aa37dc7d3f264309f66a745fc2f20bf675))

## [2.14.1](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.14.0...gawk-broadcast-desktop/v2.14.1) (2026-11-05)


### Bug Fixes

* **broadcast-desktop:** show the upload warning on a full uplink under BBR (R75) ([#711](https://github.com/Tuhis/gawk/issues/711)) ([75291af](https://github.com/Tuhis/gawk/commit/75291af0dc4f5f651535b346f97fb0a3b2508d73))

## [2.14.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.13.1...gawk-broadcast-desktop/v2.14.0) (2026-11-02)


### Features

* **r33:** WHIP ingest for OBS through gawk-whip-gateway (WG1–WG9) ([#688](https://github.com/Tuhis/gawk/issues/688)) ([f9c5f6a](https://github.com/Tuhis/gawk/commit/f9c5f6a8b7f2279c808e66f20b7141ceeeaa48d0))

## [2.13.1](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.13.0...gawk-broadcast-desktop/v2.13.1) (2026-11-01)


### Bug Fixes

* **broadcast-desktop:** count audio once and parity in the upload rate and summary ([#658](https://github.com/Tuhis/gawk/issues/658)) ([12100c7](https://github.com/Tuhis/gawk/commit/12100c7a95192d4b1292a066e057931c839f1853))

## [2.13.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.12.0...gawk-broadcast-desktop/v2.13.0) (2026-10-26)


### Features

* **r79:** room voice through a Mumble bridge (MV0–MV7) ([#595](https://github.com/Tuhis/gawk/issues/595)) ([33a4a4f](https://github.com/Tuhis/gawk/commit/33a4a4f904f79937ebddb6e0a06f3df4d12f7ba8))
* **relay:** stop ends the broadcast for viewers at once (R78) ([#568](https://github.com/Tuhis/gawk/issues/568)) ([2143db6](https://github.com/Tuhis/gawk/commit/2143db67e492e9e492301bf5002781dbed4311ea))

## [2.12.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.11.0...gawk-broadcast-desktop/v2.12.0) (2026-10-24)


### Features

* **r76:** broadcaster memory telemetry, a telemetry audit and PoP telemetry (R77) ([#563](https://github.com/Tuhis/gawk/issues/563)) ([61d93d3](https://github.com/Tuhis/gawk/commit/61d93d3e67517d7687dff97d3ad0f289b535a1fa))

## [2.11.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.10.0...gawk-broadcast-desktop/v2.11.0) (2026-10-23)


### Features

* **r74:** PoP relays, a one-click LAN relay that federates with the home fleet ([#553](https://github.com/Tuhis/gawk/issues/553)) ([a60eac9](https://github.com/Tuhis/gawk/commit/a60eac9cfd0d189d451c1e13c48a923317209b8c))


### Bug Fixes

* **broadcast-desktop:** fix an mmdevapi.dll crash and a BBR estimate that never fell ([#554](https://github.com/Tuhis/gawk/issues/554)) ([cdd6c35](https://github.com/Tuhis/gawk/commit/cdd6c35e3a0ffb88e1b51527ce73fcf14d4f836d))

## [2.10.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.9.0...gawk-broadcast-desktop/v2.10.0) (2026-10-22)


### Features

* **broadcast-desktop:** reliable uplink delivery and BBR behind settings (R73 RU3–RU5) ([#541](https://github.com/Tuhis/gawk/issues/541)) ([e3b7208](https://github.com/Tuhis/gawk/commit/e3b720842b971d4bdcab19fddce26e61a0ab7e73))
* **relay:** accept the broadcaster's uplink carriers (R73 RU1) ([#538](https://github.com/Tuhis/gawk/issues/538)) ([9b25269](https://github.com/Tuhis/gawk/commit/9b25269d8798c32028efe4ab84d336ca02e7926b))


### Bug Fixes

* **telemetry:** see leg-A loss in frames and stop blaming leg B for it (R73 RU0) ([#539](https://github.com/Tuhis/gawk/issues/539)) ([d32a506](https://github.com/Tuhis/gawk/commit/d32a506a75b4e8b7732653618e46206a8b28629e))

## [2.9.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.8.0...gawk-broadcast-desktop/v2.9.0) (2026-10-20)


### Features

* **broadcast-desktop:** keep the Windows share picker's window list current ([#531](https://github.com/Tuhis/gawk/issues/531)) ([a2d92d0](https://github.com/Tuhis/gawk/commit/a2d92d0f0684ad40ea16eba533736433982909f4))
* show open-source licences in the desktop and iOS apps (R72) ([#533](https://github.com/Tuhis/gawk/issues/533)) ([9d8837e](https://github.com/Tuhis/gawk/commit/9d8837e95356ade8643ffae9c3658d4d745eccc9))

## [2.8.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.7.0...gawk-broadcast-desktop/v2.8.0) (2026-10-19)


### Features

* **broadcast-desktop:** ask for your room name and keep it in view (R71) ([#530](https://github.com/Tuhis/gawk/issues/530)) ([49488e4](https://github.com/Tuhis/gawk/commit/49488e4070293f06b63e6a2db0ca041ce548f4c6))

## [2.7.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.6.0...gawk-broadcast-desktop/v2.7.0) (2026-10-14)


### Features

* **r40:** automatic content flagging — gawk-sampler, content flags and the screening notice (CF0–CF8) ([#500](https://github.com/Tuhis/gawk/issues/500)) ([99cf6d4](https://github.com/Tuhis/gawk/commit/99cf6d41c07803f7d5ce60716b1f7f99ba6be560))

## [2.6.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.5.0...gawk-broadcast-desktop/v2.6.0) (2026-10-07)


### Features

* **broadcast-desktop:** open the source picker on apps, remember its tab, pick on click ([#481](https://github.com/Tuhis/gawk/issues/481)) ([d6f81c1](https://github.com/Tuhis/gawk/commit/d6f81c13f5f3763277b78069cd9294070486f1aa))
* **ios:** R65 IO1 — gawk-ios scaffolding ([#458](https://github.com/Tuhis/gawk/issues/458)) ([3497d96](https://github.com/Tuhis/gawk/commit/3497d969093a63efd38d103ee27f12ddeb306d3c))
* **ios:** R65 IO2 — the broadcast pipeline, capture and the test source ([#463](https://github.com/Tuhis/gawk/issues/463)) ([2cb5bc7](https://github.com/Tuhis/gawk/commit/2cb5bc771f693c82c189b228f747ff3623b89f83))
* **ios:** R65 IO3 — the Broadcast and Settings screens ([#465](https://github.com/Tuhis/gawk/issues/465)) ([0550b2e](https://github.com/Tuhis/gawk/commit/0550b2ec610ec215c40c37eace2694da95d90efb))
* **ios:** R65 IO4 — the Rust viewer core ([#459](https://github.com/Tuhis/gawk/issues/459)) ([ffcd455](https://github.com/Tuhis/gawk/commit/ffcd455d58615ead92e82a6ec9ffad2a983ec670))
* **ios:** R65 IO5 — the native player and the Watch screen ([#466](https://github.com/Tuhis/gawk/issues/466)) ([c1fc034](https://github.com/Tuhis/gawk/commit/c1fc0340d901c9b3fd9d17bdf425920b631170c1))
* **ios:** R65 IO6/IO7 — rooms, links and broadcaster telemetry in the core ([#464](https://github.com/Tuhis/gawk/issues/464)) ([0892a55](https://github.com/Tuhis/gawk/commit/0892a559ea7cb71cce0f0d41abefd1065c56780a))
* **ios:** R68 — the iOS app UX redesign (IX1–IX9) ([#475](https://github.com/Tuhis/gawk/issues/475)) ([a34495b](https://github.com/Tuhis/gawk/commit/a34495be592438b22929ee12a10c91d807940f81))


### Bug Fixes

* **broadcast-desktop:** restart a stuck relay dial on a fresh endpoint ([#470](https://github.com/Tuhis/gawk/issues/470)) ([1139ba8](https://github.com/Tuhis/gawk/commit/1139ba87b10cd87a342a48996b8d3f50f9ca3c31))
* **broadcast-desktop:** stop the relaunch-wait test flaking on a loaded runner ([#461](https://github.com/Tuhis/gawk/issues/461)) ([eabc365](https://github.com/Tuhis/gawk/commit/eabc365916f4918e2ce6ebbcd4be6e0e3c08bf02))

## [2.5.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.4.1...gawk-broadcast-desktop/v2.5.0) (2026-10-04)


### Features

* **broadcast-desktop:** open gawk:// links in the desktop broadcaster (R66) ([#452](https://github.com/Tuhis/gawk/issues/452)) ([36f5783](https://github.com/Tuhis/gawk/commit/36f5783fd15a98e1fc42eac191968da45837da61))

## [2.4.1](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.4.0...gawk-broadcast-desktop/v2.4.1) (2026-10-02)


### Bug Fixes

* **broadcast-desktop:** make the in-place update download work and show the notice at the top ([#441](https://github.com/Tuhis/gawk/issues/441)) ([4bcd143](https://github.com/Tuhis/gawk/commit/4bcd143481b00f42b4cb66b11cb683fd0b6048be))

## [2.4.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.3.0...gawk-broadcast-desktop/v2.4.0) (2026-10-02)


### Features

* **broadcast-desktop:** pinned action bar, window fit and a remembered window size (R64) ([#433](https://github.com/Tuhis/gawk/issues/433)) ([7a4c6f3](https://github.com/Tuhis/gawk/commit/7a4c6f3ffe68699c0920ac5d0752fb0ba41cd19f))

## [2.3.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.2.0...gawk-broadcast-desktop/v2.3.0) (2026-10-01)


### Features

* **broadcast-desktop:** source preview on Ready and for Windows display shares (R63) ([#431](https://github.com/Tuhis/gawk/issues/431)) ([d3a5df6](https://github.com/Tuhis/gawk/commit/d3a5df6cc9373ec96569bb3e3ebbda0dc322a619))


### Bug Fixes

* **broadcast-desktop:** copy the code and link on one click, clear "Copied" ([#427](https://github.com/Tuhis/gawk/issues/427)) ([2a7492b](https://github.com/Tuhis/gawk/commit/2a7492b9e24f631b1da05f014306f022470d058e))

## [2.2.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.1.0...gawk-broadcast-desktop/v2.2.0) (2026-10-01)


### Features

* **broadcast-desktop:** desktop UX pass 2 (R62) ([#423](https://github.com/Tuhis/gawk/issues/423)) ([550d316](https://github.com/Tuhis/gawk/commit/550d316adeb61fd2d2df8282c4b260640c14e05f))
* **broadcast-desktop:** signed in-place update (R47) ([#421](https://github.com/Tuhis/gawk/issues/421)) ([e71ba49](https://github.com/Tuhis/gawk/commit/e71ba490008f10ef21942b60e6a653bb8c7b5ab9))

## [2.1.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v2.0.0...gawk-broadcast-desktop/v2.1.0) (2026-09-30)


### Features

* **broadcast-desktop:** check for updates every 15 minutes, add Check now; keep Cargo.lock in step with releases ([#415](https://github.com/Tuhis/gawk/issues/415)) ([bd567e5](https://github.com/Tuhis/gawk/commit/bd567e5dcd30d92d456e28112a7b90bf0c84d88e))
* **broadcast-desktop:** ship the Linux broadcaster as a .deb too (R61) ([#406](https://github.com/Tuhis/gawk/issues/406)) ([037a66e](https://github.com/Tuhis/gawk/commit/037a66e99ad88d38d7e4f6ebeaa98328849c7c1f))
* **broadcast-desktop:** tell the broadcaster when a newer release exists (R45) ([#414](https://github.com/Tuhis/gawk/issues/414)) ([d35e09a](https://github.com/Tuhis/gawk/commit/d35e09a4fa5494b163507c9b8e01c0089c592da1))


### Bug Fixes

* **broadcast-desktop:** give the macOS app bundle its Dock icon ([#405](https://github.com/Tuhis/gawk/issues/405)) ([953577e](https://github.com/Tuhis/gawk/commit/953577ef84b5c6fc2ed47ea91ecd9ddbeeca488a))

## [2.0.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v1.8.0...gawk-broadcast-desktop/v2.0.0) (2026-09-29)


### Features

* **broadcast-desktop:** Linux shell in the desktop workspace (R56 LX1–LX6) ([#398](https://github.com/Tuhis/gawk/issues/398)) ([c00b8c4](https://github.com/Tuhis/gawk/commit/c00b8c4dcc66e2a086c580649425de40880923df))

## [1.8.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v1.7.0...gawk-broadcast-desktop/v1.8.0) (2026-09-29)


### Features

* **broadcast-desktop:** notice Wi-Fi packet loss on macOS and point at the AWDL fix (R55 WU3) ([#396](https://github.com/Tuhis/gawk/issues/396)) ([23d37e7](https://github.com/Tuhis/gawk/commit/23d37e784882932d41a1d209320dad0fab7f74f7))

## [1.7.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v1.6.0...gawk-broadcast-desktop/v1.7.0) (2026-09-29)


### Features

* **r59:** usage and capacity metrics for the gawk.ioio.fi dashboard ([#387](https://github.com/Tuhis/gawk/issues/387)) ([cb9d188](https://github.com/Tuhis/gawk/commit/cb9d1884a19092b38213bf6edeec5cad2c3805d4))

## [1.6.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v1.5.2...gawk-broadcast-desktop/v1.6.0) (2026-09-28)


### Features

* **broadcast-desktop:** redesigned window — pages, gawk's look, rooms in the app (R58) ([#381](https://github.com/Tuhis/gawk/issues/381)) ([c837de4](https://github.com/Tuhis/gawk/commit/c837de4a5dc0ef7d387f48064dfa7857e92bde0b))


### Bug Fixes

* **broadcast-desktop:** no upscaling of small windows, no fps-gate drops on high-refresh displays ([#385](https://github.com/Tuhis/gawk/issues/385)) ([6129f39](https://github.com/Tuhis/gawk/commit/6129f3906595651aa2f0e7a078a789f8cdae9c9f))

## [1.5.2](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v1.5.1...gawk-broadcast-desktop/v1.5.2) (2026-09-27)


### Bug Fixes

* **r57:** close codes Chrome can read, and rooms that end cleanly ([#375](https://github.com/Tuhis/gawk/issues/375)) ([41fef4d](https://github.com/Tuhis/gawk/commit/41fef4d1ce6d7864c21d04e29dd27324bf24dfde))

## [1.5.1](https://github.com/Tuhis/gawk/compare/gawk-broadcast-desktop/v1.5.0...gawk-broadcast-desktop/v1.5.1) (2026-09-23)


### Bug Fixes

* trigger release ([f568e11](https://github.com/Tuhis/gawk/commit/f568e11b05048056d3633165fb9131c8bd54d28d))

## [1.5.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-windows/v1.4.0...gawk-broadcast-windows/v1.5.0) (2026-09-20)


### Features

* **broadcasters:** R44 — app icons for the native broadcasters (IC1–IC5) ([#328](https://github.com/Tuhis/gawk/issues/328)) ([2de0c20](https://github.com/Tuhis/gawk/commit/2de0c20cf310cb1a42062eb1d259fd4561c0c2f3))

## [1.4.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-windows/v1.3.0...gawk-broadcast-windows/v1.4.0) (2026-09-14)


### Features

* **broadcasters:** nickname names the room tile and can change while live ([#316](https://github.com/Tuhis/gawk/issues/316)) ([067bc3d](https://github.com/Tuhis/gawk/commit/067bc3df1f01796f002ac55d6b67bb3f80e971f5))

## [1.3.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-windows/v1.2.0...gawk-broadcast-windows/v1.3.0) (2026-09-10)


### Features

* **r42:** rooms — multi-POV rooms over unchanged broadcasts (RM1–RM9) ([#302](https://github.com/Tuhis/gawk/issues/302)) ([e666f74](https://github.com/Tuhis/gawk/commit/e666f741d0b22624b9313b88d4dece022890200b))

## [1.2.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-windows/v1.1.1...gawk-broadcast-windows/v1.2.0) (2026-08-31)


### Features

* **r39:** admin portal for moderation ([#280](https://github.com/Tuhis/gawk/issues/280)) ([054d70b](https://github.com/Tuhis/gawk/commit/054d70b859ee98475654e6f6ea960b51e38b10af))

## [1.1.1](https://github.com/Tuhis/gawk/compare/gawk-broadcast-windows-v1.1.0...gawk-broadcast-windows/v1.1.1) (2026-08-19)


### Bug Fixes

* reap orphaned stripe legs via viewer-owned session groups and a liveness lease ([#259](https://github.com/Tuhis/gawk/issues/259)) ([dae116e](https://github.com/Tuhis/gawk/commit/dae116e87a41ce90992d56d11a1e9c77c0ef32c6))

## [1.1.0](https://github.com/Tuhis/gawk/compare/gawk-broadcast-windows-v1.0.0...gawk-broadcast-windows-v1.1.0) (2026-08-01)


### Features

* **broadcasters:** show the build version in both native broadcaster windows ([#214](https://github.com/Tuhis/gawk/issues/214)) ([aece3fd](https://github.com/Tuhis/gawk/commit/aece3fdce6b598b506428ffcd4564f68ee0adf18))
* **gawk-broadcast-windows:** 12 Mbps default, aspect-preserving encode, custom resolution, uplink warning ([2986a7f](https://github.com/Tuhis/gawk/commit/2986a7ffc842204b0648b4cb0e0082642d0bd78f))
* **gawk-broadcast-windows:** write debug.log so encoder refusals are diagnosable (F-8) ([10de84d](https://github.com/Tuhis/gawk/commit/10de84d76ad47bf878d17399adbd2adf7df618c4))


### Bug Fixes

* **gawk-broadcast-windows:** keyframe supersede livelock left joining viewers black (F-12) ([73b0adb](https://github.com/Tuhis/gawk/commit/73b0adb53e28abb583bd6c7fb33ee280b46b13a8))
* **gawk-broadcast-windows:** negotiate the NV12 input type from the MFT itself (F-9) ([3a3ad16](https://github.com/Tuhis/gawk/commit/3a3ad16fe92d23209ceb826aee7af2fdef49ee55))
* **gawk-broadcast-windows:** stack-blob PROPVARIANT heap corruption; contain panics; remove capture border (F-10/F-11) ([7c6a376](https://github.com/Tuhis/gawk/commit/7c6a376a87258c29ed7130f3711ce47eb83a3e01))

## 1.0.0 (2026-07-31)


### Features

* R34 native Windows broadcaster — WB0–WB8 ([#208](https://github.com/Tuhis/gawk/issues/208)) ([ec20a50](https://github.com/Tuhis/gawk/commit/ec20a5051ec78781fcfd285eea97e108deeef318))


### Bug Fixes

* trigger release ([f568e11](https://github.com/Tuhis/gawk/commit/f568e11b05048056d3633165fb9131c8bd54d28d))
