package fi.ioio.gawk.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Per-server publish secrets (R37) and R17 resume tokens (docs/99 D18): one
 * small JSON file encrypted with an AES-GCM key in Android Keystore. The
 * key asks for no user authentication and no unlocked device, so a
 * broadcast resumes behind a locked screen (iOS: `AfterFirstUnlock`). Not
 * `EncryptedSharedPreferences`, which is deprecated.
 *
 * Credentials: never logged, never put in a URL or in telemetry.
 */
class SecretStore(context: Context) {
    private val file = File(context.noBackupFilesDir, "secrets.bin")
    private val lock = Any()

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(false)
                .setUnlockedDeviceRequired(false)
                .build(),
        )
        return gen.generateKey()
    }

    private fun read(): JSONObject {
        if (!file.exists()) return JSONObject()
        return try {
            val bytes = file.readBytes()
            val iv = bytes.copyOfRange(0, 12)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
            JSONObject(String(cipher.doFinal(bytes, 12, bytes.size - 12)))
        } catch (_: Exception) {
            // A key the system lost (a restore onto another device): start
            // over rather than fail every broadcast.
            JSONObject()
        }
    }

    private fun write(json: JSONObject) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val out = cipher.iv + cipher.doFinal(json.toString().toByteArray())
        val tmp = File(file.parentFile, "secrets.tmp")
        tmp.writeBytes(out)
        tmp.renameTo(file)
    }

    fun get(name: String): String? = synchronized(lock) { read().optString(name).ifEmpty { null } }

    fun set(name: String, value: String?) = synchronized(lock) {
        val json = read()
        if (value.isNullOrEmpty()) json.remove(name) else json.put(name, value)
        write(json)
    }

    /** The publish secret saved for [relay] (R37: sent to that server only). */
    fun publishSecret(relay: String): String = get("secret:$relay").orEmpty()
    fun setPublishSecret(relay: String, secret: String) = set("secret:$relay", secret)

    /** The last broadcast's code and resume token on [relay] (R17). */
    fun identity(relay: String): Pair<String, String>? {
        val v = get("identity:$relay") ?: return null
        val (code, token) = v.split(':', limit = 2).takeIf { it.size == 2 } ?: return null
        return code to token
    }

    fun setIdentity(relay: String, code: String, tokenHex: String) = set("identity:$relay", "$code:$tokenHex")
    fun clearIdentity(relay: String) = set("identity:$relay", null)

    /** A room's creator token (docs/60 D8), by server and code. */
    fun creatorToken(relay: String, code: String): String = get("room:$relay:$code").orEmpty()
    fun setCreatorToken(relay: String, code: String, tokenHex: String) = set("room:$relay:$code", tokenHex)

    companion object {
        private const val ALIAS = "gawk-secrets"
    }
}
