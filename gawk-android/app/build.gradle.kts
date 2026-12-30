// The Android app (R96, docs/99): Jetpack Compose over the Rust core in
// ../rust, which cargo-ndk builds per ABI before the APK's native libraries
// are merged, and whose Kotlin bindings UniFFI generates from the built
// library (library mode, never committed: docs/99 D8).

import javax.inject.Inject

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

val rustRoot = rootProject.layout.projectDirectory.dir("rust")

/** The component version: rust/Cargo.toml's, which release-please bumps (D23). */
val appVersion: String = rustRoot.file("Cargo.toml").asFile.readLines()
    .first { it.contains("x-release-please-version") }
    .substringAfter('"').substringBefore('"')

/** D23: monotonic as SemVer is; 1 before the first release (0.0.0), as Android needs a positive one. */
fun versionCodeOf(v: String): Int {
    val (major, minor, patch) = v.substringBefore('-').split('.').map { it.toInt() }
    return maxOf(1, major * 1_000_000 + minor * 1_000 + patch)
}

/** The ABIs to build: devices and the emulator (D8); `-Pgawk.abis=x86_64` narrows it. */
val abiList: List<String> = (findProperty("gawk.abis") as String? ?: "arm64-v8a,x86_64")
    .split(',').map { it.trim() }.filter { it.isNotEmpty() }

android {
    namespace = "fi.ioio.gawk"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    // Both pinned with the SDK pieces in scripts/install-sdk.sh.
    buildToolsVersion = "37.0.0"
    ndkVersion = "29.0.14206865"

    defaultConfig {
        applicationId = "fi.ioio.gawk"
        minSdk = 34
        targetSdk = 37
        versionName = appVersion
        versionCode = versionCodeOf(appVersion)
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        ndk { abiFilters += abiList }
    }

    // OD16: one release key from AN1, held as GitHub Actions secrets and
    // used by the release job only. Without them a release build is left
    // unsigned; PR builds are debug-signed.
    signingConfigs {
        val store = System.getenv("GAWK_ANDROID_KEYSTORE")
        if (store != null && file(store).exists()) {
            create("release") {
                storeFile = file(store)
                storePassword = System.getenv("GAWK_ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("GAWK_ANDROID_KEY_ALIAS") ?: "gawk"
                keyPassword = System.getenv("GAWK_ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            // JNA and the UniFFI bindings are reached by reflection and JNI;
            // shrinking buys little next to the native library.
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    // The launcher icon is a generated derivative of assets/icon/gawk.svg
    // (`go run ./tools/icon generate`, docs/53): consumed where it is
    // generated, never copied.
    sourceSets["main"].res.directories += "../../assets/icon/android/res"

    packaging {
        jniLibs { useLegacyPackaging = false }
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }

    lint {
        abortOnError = true
        warningsAsErrors = false
        // The Gradle dependencies are pinned and Renovate keeps them
        // current (docs/99 D8); lint's "newer version available" check
        // would fail a PR between Renovate runs.
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi")
    }
}

// --- The Rust core --------------------------------------------------------

/** `cargo ndk` for each ABI into a jniLibs-shaped directory. */
abstract class CargoNdkTask : DefaultTask() {
    @get:Inject abstract val exec: ExecOperations
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val rustDir: DirectoryProperty
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val coreDir: DirectoryProperty
    @get:Input abstract val abis: ListProperty<String>
    @get:Input abstract val profile: Property<String>
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun build() {
        val out = outputDir.get().asFile
        out.deleteRecursively()
        out.mkdirs()
        val args = mutableListOf("cargo", "ndk", "--platform", "34", "-o", out.absolutePath)
        abis.get().forEach { args += listOf("-t", it) }
        args += listOf("build", "--locked", "-p", "gawk-android-core")
        if (profile.get() == "release") args += "--release"
        exec.exec {
            workingDir = rustDir.get().asFile
            commandLine(args)
        }
    }
}

/** UniFFI's Kotlin bindings, from the built library (library mode). */
abstract class BindgenTask : DefaultTask() {
    @get:Inject abstract val exec: ExecOperations
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val jniLibs: DirectoryProperty
    @get:Internal abstract val rustDir: DirectoryProperty
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun generate() {
        val lib = jniLibs.get().asFile.walkTopDown()
            .first { it.name == "libgawk_android_core.so" }
        val out = outputDir.get().asFile
        out.deleteRecursively()
        out.mkdirs()
        exec.exec {
            workingDir = rustDir.get().asFile
            commandLine(
                "cargo", "run", "--locked", "-q", "-p", "uniffi-bindgen", "--",
                "generate", "--library", lib.absolutePath,
                "--language", "kotlin", "--no-format", "--out-dir", out.absolutePath,
            )
        }
    }
}

androidComponents {
    onVariants { variant ->
        val name = variant.name.replaceFirstChar { it.uppercase() }
        val cargo = tasks.register<CargoNdkTask>("cargoNdk$name") {
            rustDir.set(rustRoot)
            coreDir.set(rootProject.layout.projectDirectory.dir("../gawk-rust-core/crates"))
            abis.set(abiList)
            // Media code is too slow unoptimised: every variant builds the
            // release profile.
            profile.set("release")
            outputDir.set(layout.buildDirectory.dir("rust/${variant.name}/jniLibs"))
        }
        variant.sources.jniLibs?.addGeneratedSourceDirectory(cargo, CargoNdkTask::outputDir)
        val bindgen = tasks.register<BindgenTask>("uniffiBindgen$name") {
            jniLibs.set(cargo.flatMap { it.outputDir })
            rustDir.set(rustRoot)
            outputDir.set(layout.buildDirectory.dir("generated/uniffi/${variant.name}"))
        }
        variant.sources.kotlin?.addGeneratedSourceDirectory(bindgen, BindgenTask::outputDir)
    }
}

// rustls-platform-verifier's Kotlin component must be the version of the
// rustls-platform-verifier-android crate in rust/Cargo.lock (docs/99 D13).
abstract class RustlsVersion : ValueSource<String, RustlsVersion.Params> {
    interface Params : ValueSourceParameters {
        val lockFile: RegularFileProperty
    }

    override fun obtain(): String {
        val lines = parameters.lockFile.get().asFile.readLines()
        val at = lines.indexOfFirst { it.trim() == "name = \"rustls-platform-verifier-android\"" }
        check(at >= 0) { "rustls-platform-verifier-android not found in Cargo.lock" }
        return lines.drop(at + 1).first { it.trimStart().startsWith("version = ") }
            .substringAfter('"').substringBefore('"')
    }
}

val rustlsVerifierVersion = providers.of(RustlsVersion::class.java) {
    parameters.lockFile.set(rustRoot.file("Cargo.lock"))
}

configurations.configureEach {
    resolutionStrategy.eachDependency {
        if (requested.group == "org.rustls" && requested.name == "rustls-platform-verifier") {
            useVersion(rustlsVerifierVersion.get())
            because("must match the rustls-platform-verifier-android crate")
        }
    }
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.activity.compose)
    implementation(libs.core.ktx)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.lifecycle.service)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.navigation.compose)
    implementation(libs.datastore.preferences)
    implementation(libs.media)
    implementation(libs.coroutines.android)
    implementation("${libs.jna.get()}@aar")
    implementation(libs.rustls.platform.verifier)

    testImplementation(libs.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext)
    androidTestImplementation(libs.uiautomator)
    // R100 RB7: the Compose UI tests of Report, Block and the rules.
    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    debugImplementation(libs.compose.ui.test.manifest)
}

// --- Licences (docs/99 D22, D23) ------------------------------------------

/**
 * The release APK's Maven dependencies and the licences their POMs declare,
 * as JSON, for tools/licenses/gen-notices.py: the notices file
 * (`gen-notices.py android`) and the allowlist gate (`--check android`).
 * Written beside this file and committed, so the generator runs without
 * Gradle (Renovate's post-upgrade task has none); android.yml fails when the
 * committed copy is stale. Not configuration-cache compatible: it resolves
 * POMs at execution time.
 */
tasks.register("runtimeLicenses") {
    notCompatibleWithConfigurationCache("resolves POMs while running")
    val out = layout.projectDirectory.file("runtime-licenses.json")
    outputs.file(out)
    doLast {
        val config = configurations.getByName("releaseRuntimeClasspath")
        val ids = config.incoming.resolutionResult.allComponents
            .mapNotNull { it.id as? org.gradle.api.artifacts.component.ModuleComponentIdentifier }
        val poms = dependencies.createArtifactResolutionQuery()
            .forComponents(ids)
            .withArtifacts(MavenModule::class.java, MavenPomArtifact::class.java)
            .execute()
        fun licences(pom: File, seen: Int = 0): List<Pair<String, String>> {
            val doc = javax.xml.parsers.DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(pom)
            val nodes = doc.getElementsByTagName("license")
            val found = (0 until nodes.length).map { i ->
                val e = nodes.item(i) as org.w3c.dom.Element
                fun text(tag: String) = e.getElementsByTagName(tag).item(0)?.textContent?.trim().orEmpty()
                text("name") to text("url")
            }
            if (found.isNotEmpty() || seen > 4) return found
            // Inherited from a parent POM.
            val parent = doc.getElementsByTagName("parent").item(0) as? org.w3c.dom.Element ?: return found
            fun p(tag: String) = parent.getElementsByTagName(tag).item(0)?.textContent?.trim().orEmpty()
            val parentPom = dependencies.createArtifactResolutionQuery()
                .forModule(p("groupId"), p("artifactId"), p("version"))
                .withArtifacts(MavenModule::class.java, MavenPomArtifact::class.java)
                .execute().resolvedComponents
                .flatMap { it.getArtifacts(MavenPomArtifact::class.java) }
                .filterIsInstance<org.gradle.api.artifacts.result.ResolvedArtifactResult>()
                .firstOrNull()?.file ?: return found
            return licences(parentPom, seen + 1)
        }
        val entries = poms.resolvedComponents.sortedBy { it.id.displayName }.map { c ->
            val id = c.id as org.gradle.api.artifacts.component.ModuleComponentIdentifier
            val pom = c.getArtifacts(MavenPomArtifact::class.java)
                .filterIsInstance<org.gradle.api.artifacts.result.ResolvedArtifactResult>()
                .firstOrNull()?.file
            val l = pom?.let { licences(it) }.orEmpty()
            groovy.json.JsonOutput.toJson(
                mapOf(
                    "group" to id.group,
                    "name" to id.module,
                    "version" to id.version,
                    "licenses" to l.map { mapOf("name" to it.first, "url" to it.second) },
                ),
            )
        }
        out.asFile.writeText("[\n" + entries.joinToString(",\n") + "\n]\n")
    }
}
