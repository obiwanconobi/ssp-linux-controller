//! Optional OS keyring storage for device passwords.
//!
//! This is deliberately a small module: the password is only used to compute
//! the device's challenge hash, and is never written to logs or app data.
//! Linux uses Secret Service, macOS the Keychain, and Windows Credential
//! Manager. Mobile builds fall back to an in-memory session prompt.

#[cfg(not(any(target_os = "android", target_os = "ios")))]
const SERVICE: &str = "StompStation";
const TONE3000_ACCOUNT: &str = "tone3000";

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn load(address: &str) -> Option<String> {
    let entry = keyring::Entry::new(SERVICE, address).ok()?;
    match entry.get_password() {
        Ok(password) => Some(password),
        Err(keyring::Error::NoEntry) => None,
        Err(error) => {
            eprintln!("keyring password lookup failed: {error}");
            None
        }
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn save(address: &str, password: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(SERVICE, address)
        .map_err(|error| format!("keyring unavailable: {error}"))?;
    entry
        .set_password(password)
        .map_err(|error| format!("could not save the password: {error}"))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn forget(address: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(SERVICE, address)
        .map_err(|error| format!("keyring unavailable: {error}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(format!("could not remove the saved password: {error}")),
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn load_tone3000() -> Option<String> {
    let entry = keyring::Entry::new(SERVICE, TONE3000_ACCOUNT).ok()?;
    match entry.get_password() {
        Ok(token) => Some(token),
        Err(keyring::Error::NoEntry) => None,
        Err(error) => {
            eprintln!("keyring TONE3000 token lookup failed: {error}");
            None
        }
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn save_tone3000(token: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(SERVICE, TONE3000_ACCOUNT)
        .map_err(|error| format!("keyring unavailable: {error}"))?;
    entry
        .set_password(token)
        .map_err(|error| format!("could not save the TONE3000 session: {error}"))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn forget_tone3000() -> Result<(), String> {
    let entry = keyring::Entry::new(SERVICE, TONE3000_ACCOUNT)
        .map_err(|error| format!("keyring unavailable: {error}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(format!("could not remove the TONE3000 session: {error}")),
    }
}

#[cfg(target_os = "ios")]
pub fn load(_address: &str) -> Option<String> {
    None
}

#[cfg(target_os = "ios")]
pub fn load_tone3000() -> Option<String> {
    None
}

#[cfg(target_os = "ios")]
pub fn save_tone3000(_token: &str) -> Result<(), String> {
    Err("secure TONE3000 token storage is not available on this platform yet".into())
}

#[cfg(target_os = "ios")]
pub fn forget_tone3000() -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "ios")]
pub fn save(_address: &str, _password: &str) -> Result<(), String> {
    Err("saving a device password is not available on this platform yet".into())
}

#[cfg(target_os = "ios")]
pub fn forget(_address: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "android")]
pub fn load(address: &str) -> Option<String> {
    secret_store::load(&format!("device:{address}"))
}

#[cfg(target_os = "android")]
pub fn save(address: &str, password: &str) -> Result<(), String> {
    secret_store::save(&format!("device:{address}"), password)
}

#[cfg(target_os = "android")]
pub fn forget(address: &str) -> Result<(), String> {
    secret_store::delete(&format!("device:{address}"))
}

#[cfg(target_os = "android")]
pub fn load_tone3000() -> Option<String> {
    secret_store::load(TONE3000_ACCOUNT)
}

#[cfg(target_os = "android")]
pub fn save_tone3000(token: &str) -> Result<(), String> {
    secret_store::save(TONE3000_ACCOUNT, token)
}

#[cfg(target_os = "android")]
pub fn forget_tone3000() -> Result<(), String> {
    secret_store::delete(TONE3000_ACCOUNT)
}

#[cfg(target_os = "android")]
mod secret_store {
    use jni::objects::{JClass, JObject, JString, JValue};
    use jni::{jni_sig, jni_str, Env, JavaVM};

    const CLASS_NAME: &str = "pro.stompstation.desktop.SecretStore";

    pub fn load(name: &str) -> Option<String> {
        match with_store(|env, class, context| {
            let name = env.new_string(name)?;
            let result = env.call_static_method(
                class,
                jni_str!("load"),
                jni_sig!("(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;"),
                &[JValue::Object(context), JValue::from(&name)],
            )?;
            let value = result.l()?;
            if value.is_null() {
                return Ok(None);
            }
            let value = env.cast_local::<JString>(value)?;
            Ok(Some(value.try_to_string(env)?))
        }) {
            Ok(value) => value,
            Err(error) => {
                eprintln!("Android credential load failed: {error}");
                None
            }
        }
    }

    pub fn save(name: &str, value: &str) -> Result<(), String> {
        let saved = with_store(|env, class, context| {
            let name = env.new_string(name)?;
            let value = env.new_string(value)?;
            let result = env.call_static_method(
                class,
                jni_str!("save"),
                jni_sig!("(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)Z"),
                &[
                    JValue::Object(context),
                    JValue::from(&name),
                    JValue::from(&value),
                ],
            )?;
            result.z()
        })
        .map_err(|error| format!("Android credential store failed: {error}"))?;
        if saved {
            Ok(())
        } else {
            Err("the Android Keystore rejected the credential".into())
        }
    }

    pub fn delete(name: &str) -> Result<(), String> {
        let deleted = with_store(|env, class, context| {
            let name = env.new_string(name)?;
            let result = env.call_static_method(
                class,
                jni_str!("delete"),
                jni_sig!("(Landroid/content/Context;Ljava/lang/String;)Z"),
                &[JValue::Object(context), JValue::from(&name)],
            )?;
            result.z()
        })
        .map_err(|error| format!("Android credential store failed: {error}"))?;
        if deleted {
            Ok(())
        } else {
            Err("the Android Keystore could not delete the credential".into())
        }
    }

    fn with_store<T>(
        call: impl FnOnce(&mut Env<'_>, &JClass<'_>, &JObject<'_>) -> jni::errors::Result<T>,
    ) -> jni::errors::Result<T> {
        let context = ndk_context::android_context();
        let vm = unsafe { JavaVM::from_raw(context.vm().cast()) };
        vm.attach_current_thread(|env| {
            let context = unsafe { JObject::from_raw(env, context.context().cast()) };
            let loader = env
                .call_method(
                    &context,
                    jni_str!("getClassLoader"),
                    jni_sig!("()Ljava/lang/ClassLoader;"),
                    &[],
                )?
                .l()?;
            let class_name = env.new_string(CLASS_NAME)?;
            let class = env
                .call_method(
                    &loader,
                    jni_str!("loadClass"),
                    jni_sig!("(Ljava/lang/String;)Ljava/lang/Class;"),
                    &[JValue::from(&class_name)],
                )?
                .l()?;
            let class = env.cast_local::<JClass>(class)?;
            call(env, &class, &context)
        })
    }
}

#[cfg(all(test, not(any(target_os = "android", target_os = "ios"))))]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires an unlocked desktop keyring"]
    fn keyring_round_trip() {
        let address = "test:stompstation:auth-smoke";
        forget(address).unwrap();
        save(address, "test-password").unwrap();
        assert_eq!(load(address).as_deref(), Some("test-password"));
        forget(address).unwrap();
        assert_eq!(load(address), None);
    }
}
