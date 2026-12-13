// gawk-android (R96, docs/99 D8): one :app module over the Rust core in
// rust/. Dependencies are pinned in gradle/libs.versions.toml and kept
// current by Renovate.
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // rustls-platform-verifier's Kotlin component (docs/99 D13): its
        // own Maven repository on GitHub, at the version the Rust crate
        // pins (app/build.gradle.kts reads it from rust/Cargo.lock).
        maven {
            url = uri("https://github.com/rustls/rustls-platform-verifier/raw/maven-archive/android-release-support/maven/")
            content { includeGroup("org.rustls") }
        }
    }
}

rootProject.name = "gawk-android"
include(":app")
