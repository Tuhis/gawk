# Changelog

## [1.2.2](https://github.com/Tuhis/gawk/compare/gawk-sampler/v1.2.1...gawk-sampler/v1.2.2) (2026-12-17)


### Bug Fixes

* **admin:** move apiextensions-apiserver to v0.38.0 with client-go ([a19f2f3](https://github.com/Tuhis/gawk/commit/a19f2f3823d4f87df81838980ed1244648bfacc2))
* **server:** subscribe the PoP hello refresh before the link dials ([4587ea3](https://github.com/Tuhis/gawk/commit/4587ea381effb6bd2e4d289eb7ebebbd4fa012b3))

## [1.2.1](https://github.com/Tuhis/gawk/compare/gawk-sampler/v1.2.0...gawk-sampler/v1.2.1) (2026-12-07)


### Bug Fixes

* **sampler:** retry fetch-model on a dropped connection, a 5xx or a 429 ([#956](https://github.com/Tuhis/gawk/issues/956)) ([f7cc0f0](https://github.com/Tuhis/gawk/commit/f7cc0f0796261232ed44f93b96e8bd0506acda2d))

## [1.2.0](https://github.com/Tuhis/gawk/compare/gawk-sampler/v1.1.2...gawk-sampler/v1.2.0) (2026-11-29)


### Features

* cameras in a room (R89, CM0–CM8) ([#875](https://github.com/Tuhis/gawk/issues/875)) ([1766519](https://github.com/Tuhis/gawk/commit/1766519d260e3255b5a975ecb1bcb5f2808d5ad3))

## [1.1.2](https://github.com/Tuhis/gawk/compare/gawk-sampler/v1.1.1...gawk-sampler/v1.1.2) (2026-11-25)


### Bug Fixes

* **sampler:** keep the ffmpeg-exec helper from mmapping under its RLIMIT_AS ([#827](https://github.com/Tuhis/gawk/issues/827)) ([9cf8603](https://github.com/Tuhis/gawk/commit/9cf86032a5dbbd3361e02841e2b47fe70ba21546))

## [1.1.1](https://github.com/Tuhis/gawk/compare/gawk-sampler/v1.1.0...gawk-sampler/v1.1.1) (2026-11-20)


### Bug Fixes

* **sampler:** fetch ONNX Runtime from NuGet, the GitHub release asset is gone ([#823](https://github.com/Tuhis/gawk/issues/823)) ([72a3ff9](https://github.com/Tuhis/gawk/commit/72a3ff98b50ede67de48364afbf256d855f8e889))

## [1.1.0](https://github.com/Tuhis/gawk/compare/gawk-sampler/v1.0.0...gawk-sampler/v1.1.0) (2026-10-15)


### Features

* **r70:** broadcast moderation timeline (MT1–MT6) ([#507](https://github.com/Tuhis/gawk/issues/507)) ([25a0768](https://github.com/Tuhis/gawk/commit/25a0768bde09aeed9eea0d788bd218a6724da36f))

## 1.0.0 (2026-10-14)


### Features

* **r40:** automatic content flagging — gawk-sampler, content flags and the screening notice (CF0–CF8) ([#500](https://github.com/Tuhis/gawk/issues/500)) ([99cf6d4](https://github.com/Tuhis/gawk/commit/99cf6d41c07803f7d5ce60716b1f7f99ba6be560))


### Bug Fixes

* trigger release ([f568e11](https://github.com/Tuhis/gawk/commit/f568e11b05048056d3633165fb9131c8bd54d28d))
