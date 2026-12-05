package pro.stompstation.desktop

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Small encrypted store for credentials that must survive app restarts.
 *
 * Values are encrypted with a non-exportable AndroidKeyStore AES-GCM key and
 * only ciphertext is written to private SharedPreferences. The Keystore key is
 * not included in Android backup, so the preferences file is excluded from
 * backup/transfer as well.
 */
object SecretStore {
  private const val TAG = "StompStation"
  private const val ANDROID_KEYSTORE = "AndroidKeyStore"
  private const val KEY_ALIAS = "stompstation-credentials"
  private const val PREFS_NAME = "stompstation_secure"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"
  private const val GCM_TAG_BITS = 128
  private const val KEY_SIZE_BITS = 256
  private const val PREF_KEY_PREFIX = "v1:"

  @JvmStatic
  @Synchronized
  fun save(context: Context, name: String, value: String): Boolean {
    return try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
      cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
      val ciphertext = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
      val iv = cipher.iv
      val payload = ByteArray(1 + iv.size + ciphertext.size)
      payload[0] = iv.size.toByte()
      System.arraycopy(iv, 0, payload, 1, iv.size)
      System.arraycopy(ciphertext, 0, payload, 1 + iv.size, ciphertext.size)
      preferences(context)
        .edit()
        .putString(preferenceKey(name), Base64.encodeToString(payload, Base64.NO_WRAP))
        .commit()
    } catch (error: Exception) {
      Log.e(TAG, "SecretStore save failed", error)
      false
    }
  }

  @JvmStatic
  @Synchronized
  fun load(context: Context, name: String): String? {
    val preferences = preferences(context)
    val encoded = preferences.getString(preferenceKey(name), null) ?: return null
    return try {
      val payload = Base64.decode(encoded, Base64.NO_WRAP)
      if (payload.size < 2) {
        preferences.edit().remove(preferenceKey(name)).commit()
        return null
      }
      val ivSize = payload[0].toInt() and 0xff
      if (ivSize == 0 || payload.size <= 1 + ivSize) {
        preferences.edit().remove(preferenceKey(name)).commit()
        return null
      }
      val iv = payload.copyOfRange(1, 1 + ivSize)
      val ciphertext = payload.copyOfRange(1 + ivSize, payload.size)
      val key = getKey()
      if (key == null) {
        preferences.edit().remove(preferenceKey(name)).commit()
        return null
      }
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
      cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
      String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    } catch (error: Exception) {
      Log.e(TAG, "SecretStore load failed", error)
      preferences.edit().remove(preferenceKey(name)).commit()
      null
    }
  }

  @JvmStatic
  @Synchronized
  fun delete(context: Context, name: String): Boolean {
    return try {
      preferences(context).edit().remove(preferenceKey(name)).commit()
    } catch (error: Exception) {
      Log.e(TAG, "SecretStore delete failed", error)
      false
    }
  }

  private fun preferences(context: Context) =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun preferenceKey(name: String): String =
    PREF_KEY_PREFIX + Base64.encodeToString(name.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)

  private fun getKey(): SecretKey? {
    val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    return keyStore.getKey(KEY_ALIAS, null) as? SecretKey
  }

  private fun getOrCreateKey(): SecretKey {
    getKey()?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(
        KEY_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(KEY_SIZE_BITS)
        .setRandomizedEncryptionRequired(true)
        .build(),
    )
    return generator.generateKey()
  }
}
