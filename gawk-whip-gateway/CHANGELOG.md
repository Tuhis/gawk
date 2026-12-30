# Changelog

## [1.2.2](https://github.com/Tuhis/gawk/compare/gawk-whip-gateway/v1.2.1...gawk-whip-gateway/v1.2.2) (2026-12-17)


### Bug Fixes

* **admin:** move apiextensions-apiserver to v0.38.0 with client-go ([a19f2f3](https://github.com/Tuhis/gawk/commit/a19f2f3823d4f87df81838980ed1244648bfacc2))
* **server:** subscribe the PoP hello refresh before the link dials ([4587ea3](https://github.com/Tuhis/gawk/commit/4587ea381effb6bd2e4d289eb7ebebbd4fa012b3))

## [1.2.1](https://github.com/Tuhis/gawk/compare/gawk-whip-gateway/v1.2.0...gawk-whip-gateway/v1.2.1) (2026-12-10)


### Bug Fixes

* **server:** ten relay bugs from the architecture review, and the refactors that came with them ([#968](https://github.com/Tuhis/gawk/issues/968)) ([46dba00](https://github.com/Tuhis/gawk/commit/46dba0069dc0774d24ee1fbd2cbc72d2f4d182ff))

## [1.2.0](https://github.com/Tuhis/gawk/compare/gawk-whip-gateway/v1.1.0...gawk-whip-gateway/v1.2.0) (2026-11-04)


### Features

* **whip-gateway:** per-session broadcaster telemetry and a 60 ms reorder floor (WG11) ([#699](https://github.com/Tuhis/gawk/issues/699)) ([9eb49b6](https://github.com/Tuhis/gawk/commit/9eb49b6d2662be61afca34538e80e89535e5e598))

## [1.1.0](https://github.com/Tuhis/gawk/compare/gawk-whip-gateway/v1.0.0...gawk-whip-gateway/v1.1.0) (2026-11-02)


### Features

* **whip-gateway:** route the WHIP endpoint through Gateway API with Envoy Gateway's key hash ([#689](https://github.com/Tuhis/gawk/issues/689)) ([66756f1](https://github.com/Tuhis/gawk/commit/66756f1225b635c79ec5048fce00f13728dedced))

## 1.0.0 (2026-11-02)


### Features

* **r33:** WHIP ingest for OBS through gawk-whip-gateway (WG1–WG9) ([#688](https://github.com/Tuhis/gawk/issues/688)) ([f9c5f6a](https://github.com/Tuhis/gawk/commit/f9c5f6a8b7f2279c808e66f20b7141ceeeaa48d0))
