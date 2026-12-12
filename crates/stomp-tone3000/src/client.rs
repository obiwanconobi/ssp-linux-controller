use reqwest::header::{ACCEPT, LOCATION};
use reqwest::StatusCode;
use serde_json::Value;
use url::Url;

use crate::error::{Result, Tone3000Error};
use crate::types::{ModelDownloadInfo, ModelDto, ToneDto, ToneListKind, UserProfile};
use crate::{API_BASE, WEB_BASE};

const PALETTES: [&str; 6] = ["orange", "blue", "amber", "red", "green", "violet"];

#[derive(Debug)]
pub struct DownloadedFile {
    pub path: std::path::PathBuf,
    pub bytes: u64,
}

pub struct Tone3000Client {
    http: reqwest::Client,
    download_http: reqwest::Client,
    api_base: String,
    web_base: String,
}

impl Tone3000Client {
    pub fn new() -> Result<Self> {
        Self::with_bases(API_BASE, WEB_BASE)
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    pub fn with_bases(api_base: impl Into<String>, web_base: impl Into<String>) -> Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent(format!(
                "StompStation/{} (+https://github.com/obiwanconobi/ssp-linux-controller)",
                env!("CARGO_PKG_VERSION")
            ))
            .timeout(std::time::Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| Tone3000Error::Http(error.to_string()))?;
        let download_http = reqwest::Client::builder()
            .user_agent(format!(
                "StompStation/{} (+https://github.com/obiwanconobi/ssp-linux-controller)",
                env!("CARGO_PKG_VERSION")
            ))
            .connect_timeout(std::time::Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| Tone3000Error::Http(error.to_string()))?;
        Ok(Self {
            http,
            download_http,
            api_base: api_base.into().trim_end_matches('/').to_string(),
            web_base: web_base.into().trim_end_matches('/').to_string(),
        })
    }

    pub async fn list_tones(
        &self,
        token: &str,
        kind: ToneListKind,
        gear: Option<&str>,
        page: u32,
        page_size: u32,
    ) -> Result<Vec<ToneDto>> {
        let mut url = Url::parse(&format!("{}/tones/{}", self.api_base, kind.as_path()))
            .map_err(|error| Tone3000Error::Url(error.to_string()))?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("page", &page.max(1).to_string());
            query.append_pair("page_size", &page_size.clamp(1, 100).to_string());
            if let Some(gear) = gear.filter(|value| !value.trim().is_empty()) {
                query.append_pair("gears", gear);
            }
        }

        let value = match self.get_json(token, url).await {
            Ok(value) => value,
            Err(Tone3000Error::NotFound) => {
                // Some deployments expose the bounded lists as /tones?sort=…
                let mut fallback = Url::parse(&format!("{}/tones", self.api_base))
                    .map_err(|error| Tone3000Error::Url(error.to_string()))?;
                {
                    let mut query = fallback.query_pairs_mut();
                    query.append_pair("sort", kind.as_path());
                    query.append_pair("page", &page.max(1).to_string());
                    query.append_pair("page_size", &page_size.clamp(1, 100).to_string());
                    if let Some(gear) = gear.filter(|value| !value.trim().is_empty()) {
                        query.append_pair("gears", gear);
                    }
                }
                self.get_json(token, fallback).await?
            }
            Err(error) => return Err(error),
        };

        let mut tones = Vec::new();
        for (index, item) in array_items(&value).into_iter().enumerate() {
            let Some(tone) = tone_from_value(item, index + 1, &self.web_base) else {
                continue;
            };
            if let Some(gear) = gear.filter(|value| !value.is_empty()) {
                if tone.gear != gear {
                    continue;
                }
            }
            tones.push(tone);
        }
        Ok(tones)
    }

    pub async fn get_tone(&self, token: &str, tone_id: &str) -> Result<ToneDto> {
        let mut url = Url::parse(&format!("{}/tones/{}", self.api_base, tone_id))
            .map_err(|error| Tone3000Error::Url(error.to_string()))?;
        url.query_pairs_mut().append_pair("architecture", "2");
        let value = self.get_json(token, url).await?;
        let tone_value = unwrap_tone(&value);
        let mut tone = tone_from_value(tone_value, 1, &self.web_base).ok_or_else(|| {
            Tone3000Error::InvalidResponse("tone payload is missing an id".into())
        })?;

        let mut models = self.list_models(token, tone_id, &tone.format, "2").await?;
        if models.is_empty() {
            models = self.list_models(token, tone_id, &tone.format, "1").await?;
        }
        if models.is_empty() {
            if let Some(embedded) = tone_value.get("models").and_then(Value::as_array) {
                for item in embedded {
                    if let Some(model) = model_from_value(item, &tone.format) {
                        tone.models.push(model);
                    }
                }
            }
        } else {
            tone.models = models;
        }
        if !tone.models.is_empty() {
            tone.models_count = tone.models.len();
        }
        if tone.size_bytes.is_none() {
            tone.size_bytes = tone.models.first().map(|model| model.size_bytes);
        }
        Ok(tone)
    }

    pub async fn list_models(
        &self,
        token: &str,
        tone_id: &str,
        tone_format: &str,
        architecture: &str,
    ) -> Result<Vec<ModelDto>> {
        let mut models = Vec::new();
        // Fetch every page; the API caps a page at 100 and a tone can have
        // more than one page of models. Bound the loop so a misbehaving
        // `has_more`-like endpoint cannot page forever.
        for page in 1..=10 {
            let mut url = Url::parse(&format!("{}/models", self.api_base))
                .map_err(|error| Tone3000Error::Url(error.to_string()))?;
            {
                let mut query = url.query_pairs_mut();
                query.append_pair("tone_id", tone_id);
                query.append_pair("architecture", architecture);
                query.append_pair("page_size", "100");
                query.append_pair("page", &page.to_string());
            }
            let value = self.get_json(token, url).await?;
            let items = array_items(&value);
            let count = items.len();
            for item in items {
                if let Some(model) = model_from_value(item, tone_format) {
                    models.push(model);
                }
            }
            if count < 100 {
                break;
            }
        }
        Ok(models)
    }

    pub async fn find_model(
        &self,
        token: &str,
        tone_id: &str,
        model_id: &str,
    ) -> Result<ModelDownloadInfo> {
        match self.find_model_in(token, tone_id, model_id, "2").await {
            Ok(model) => Ok(model),
            Err(Tone3000Error::NotFound) => self.find_model_in(token, tone_id, model_id, "1").await,
            Err(error) => Err(error),
        }
    }

    async fn find_model_in(
        &self,
        token: &str,
        tone_id: &str,
        model_id: &str,
        architecture: &str,
    ) -> Result<ModelDownloadInfo> {
        let mut url = Url::parse(&format!("{}/models", self.api_base))
            .map_err(|error| Tone3000Error::Url(error.to_string()))?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("tone_id", tone_id);
            query.append_pair("architecture", architecture);
            query.append_pair("page_size", "100");
        }
        let value = self.get_json(token, url).await?;
        for item in array_items(&value) {
            let Some(object) = item.as_object() else {
                continue;
            };
            let id = string_field(object, &["id", "model_id", "uuid"]).unwrap_or_default();
            if id != model_id {
                continue;
            }
            let url = string_field(
                object,
                &["model_url", "url", "download_url", "file_url", "href"],
            )
            .ok_or_else(|| Tone3000Error::InvalidResponse("model has no download URL".into()))?;
            let name = string_field(object, &["name", "title", "model_name"])
                .unwrap_or_else(|| format!("model-{model_id}"));
            let format = normalize_format(
                &string_field(object, &["format", "platform"]).unwrap_or_else(|| "nam".into()),
            );
            let architecture =
                string_field(object, &["architecture", "architecture_version", "arch"])
                    .map(|value| normalize_architecture(&value));
            let size_bytes = number_field(object, &["size", "size_bytes", "file_size", "bytes"]);
            return Ok(ModelDownloadInfo {
                url,
                name,
                format,
                architecture,
                size_bytes,
            });
        }
        Err(Tone3000Error::NotFound)
    }

    pub async fn download_model(
        &self,
        token: &str,
        model: &ModelDownloadInfo,
        max_bytes: usize,
    ) -> Result<Vec<u8>> {
        let mut response = self.open_download(token, model, max_bytes).await?;
        let mut bytes = Vec::with_capacity(
            response
                .content_length()
                .map(|length| length as usize)
                .unwrap_or(0)
                .min(max_bytes),
        );
        loop {
            let chunk = tokio::time::timeout(std::time::Duration::from_secs(30), response.chunk())
                .await
                .map_err(|_| Tone3000Error::Http("model download stalled".to_string()))?
                .map_err(|error| Tone3000Error::Http(error.to_string()))?;
            let Some(chunk) = chunk else { break };
            if bytes.len().saturating_add(chunk.len()) > max_bytes {
                return Err(Tone3000Error::TooLarge);
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    /// Stream a model straight into `path` (a caller-owned `.part` file) so a
    /// download never holds the whole payload in memory. The path is removed
    /// when the transfer or the size check fails.
    pub async fn download_model_to(
        &self,
        token: &str,
        model: &ModelDownloadInfo,
        max_bytes: usize,
        path: &std::path::Path,
    ) -> Result<DownloadedFile> {
        let mut response = self.open_download(token, model, max_bytes).await?;
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let mut file = tokio::fs::File::create(path).await?;
        let result: Result<u64> = async {
            let mut total = 0u64;
            loop {
                let chunk =
                    tokio::time::timeout(std::time::Duration::from_secs(30), response.chunk())
                        .await
                        .map_err(|_| Tone3000Error::Http("model download stalled".to_string()))?
                        .map_err(|error| Tone3000Error::Http(error.to_string()))?;
                let Some(chunk) = chunk else { break };
                total = total.saturating_add(chunk.len() as u64);
                if total > max_bytes as u64 {
                    return Err(Tone3000Error::TooLarge);
                }
                tokio::io::AsyncWriteExt::write_all(&mut file, &chunk).await?;
            }
            tokio::io::AsyncWriteExt::flush(&mut file).await?;
            Ok(total)
        }
        .await;
        drop(file);
        match result {
            Ok(bytes) => Ok(DownloadedFile {
                path: path.to_path_buf(),
                bytes,
            }),
            Err(error) => {
                let _ = tokio::fs::remove_file(path).await;
                Err(error)
            }
        }
    }

    /// Fetch a successful download response, following the bounded redirect
    /// chain and checking the declared size before any body is read.
    async fn open_download(
        &self,
        token: &str,
        model: &ModelDownloadInfo,
        max_bytes: usize,
    ) -> Result<reqwest::Response> {
        let mut current = self.resolve_url(&model.url)?;
        let web_host = Url::parse(&self.web_base)
            .ok()
            .and_then(|url| url.host_str().map(str::to_string));
        let authorized = |host: Option<&str>| {
            host == web_host.as_deref()
                || matches!(host, Some("tone3000.com") | Some("www.tone3000.com"))
        };
        let mut send_auth = authorized(current.host_str());

        for _ in 0..6 {
            let mut request = self
                .download_http
                .get(current.clone())
                .header(ACCEPT, "application/octet-stream");
            if send_auth {
                request = request.bearer_auth(token);
            }
            let response = tokio::time::timeout(std::time::Duration::from_secs(30), request.send())
                .await
                .map_err(|_| Tone3000Error::Http("model download timed out".to_string()))?
                .map_err(|error| Tone3000Error::Http(error.to_string()))?;
            let status = response.status();

            if status.is_redirection() {
                let location = response
                    .headers()
                    .get(LOCATION)
                    .and_then(|value| value.to_str().ok())
                    .ok_or_else(|| {
                        Tone3000Error::InvalidResponse("redirect without a location".into())
                    })?;
                let next = current
                    .join(location)
                    .map_err(|error| Tone3000Error::Url(error.to_string()))?;
                if !authorized(next.host_str()) {
                    send_auth = false;
                }
                current = next;
                continue;
            }
            if status == StatusCode::UNAUTHORIZED {
                return Err(Tone3000Error::Unauthorized);
            }
            if status == StatusCode::TOO_MANY_REQUESTS {
                return Err(Tone3000Error::RateLimited);
            }
            if status.is_server_error() {
                return Err(Tone3000Error::Server(format!(
                    "model download returned HTTP {status}"
                )));
            }
            if !status.is_success() {
                return Err(Tone3000Error::Api(format!(
                    "model download returned HTTP {status}"
                )));
            }
            if let Some(length) = response.content_length() {
                if length as usize > max_bytes {
                    return Err(Tone3000Error::TooLarge);
                }
            }
            return Ok(response);
        }
        Err(Tone3000Error::Api("too many download redirects".into()))
    }

    pub async fn get_user(&self, token: &str) -> Result<UserProfile> {
        let url = Url::parse(&format!("{}/user", self.api_base))
            .map_err(|error| Tone3000Error::Url(error.to_string()))?;
        let value = match self.get_json(token, url).await {
            Ok(value) => value,
            Err(Tone3000Error::NotFound) => return Ok(UserProfile::default()),
            Err(error) => return Err(error),
        };
        let object = unwrap_tone(&value).as_object().ok_or_else(|| {
            Tone3000Error::InvalidResponse("user payload is not an object".into())
        })?;
        Ok(UserProfile {
            username: string_field(object, &["username", "handle"]),
            display_name: string_field(object, &["display_name", "displayName", "name"]),
            avatar_url: string_field(object, &["avatar_url", "avatarUrl", "avatar"]),
        })
    }

    async fn get_json(&self, token: &str, url: Url) -> Result<Value> {
        let response = self
            .http
            .get(url)
            .bearer_auth(token)
            .header(ACCEPT, "application/json")
            .send()
            .await
            .map_err(|error| Tone3000Error::Http(error.to_string()))?;
        let status = response.status();
        if status == StatusCode::UNAUTHORIZED {
            return Err(Tone3000Error::Unauthorized);
        }
        if status == StatusCode::NOT_FOUND {
            return Err(Tone3000Error::NotFound);
        }
        if status == StatusCode::TOO_MANY_REQUESTS {
            return Err(Tone3000Error::RateLimited);
        }
        if status == StatusCode::FORBIDDEN {
            return Err(Tone3000Error::Api(
                "this tone is not available to your TONE3000 account".into(),
            ));
        }
        if status.is_server_error() {
            return Err(Tone3000Error::Server(format!(
                "TONE3000 returned HTTP {status}"
            )));
        }
        if !status.is_success() {
            return Err(Tone3000Error::Api(format!(
                "TONE3000 returned HTTP {status}"
            )));
        }
        let text = response
            .text()
            .await
            .map_err(|error| Tone3000Error::Http(error.to_string()))?;
        serde_json::from_str(&text).map_err(|_| Tone3000Error::InvalidResponse(text))
    }

    fn resolve_url(&self, value: &str) -> Result<Url> {
        let value = value.trim();
        if value.starts_with("http://") || value.starts_with("https://") {
            Url::parse(value).map_err(|error| Tone3000Error::Url(error.to_string()))
        } else if value.starts_with('/') {
            Url::parse(&self.web_base)
                .and_then(|base| base.join(value))
                .map_err(|error| Tone3000Error::Url(error.to_string()))
        } else {
            Url::parse(&format!("{}/{}", self.web_base, value))
                .map_err(|error| Tone3000Error::Url(error.to_string()))
        }
    }
}

fn unwrap_tone(value: &Value) -> &Value {
    for key in ["tone", "data", "item", "result"] {
        if let Some(inner) = value.get(key) {
            return inner;
        }
    }
    value
}

fn array_items(value: &Value) -> Vec<&Value> {
    if let Some(items) = value.as_array() {
        return items.iter().collect();
    }
    for key in ["data", "tones", "models", "items", "results", "tracks"] {
        if let Some(inner) = value.get(key) {
            if let Some(items) = inner.as_array() {
                return items.iter().collect();
            }
            for nested_key in ["tones", "models", "items", "results"] {
                if let Some(items) = inner.get(nested_key).and_then(Value::as_array) {
                    return items.iter().collect();
                }
            }
        }
    }
    Vec::new()
}

fn scalar_string(value: &Value) -> Option<String> {
    if let Some(value) = value.as_str() {
        return Some(value.to_string());
    }
    if let Some(value) = value.as_i64() {
        return Some(value.to_string());
    }
    if let Some(value) = value.as_f64() {
        return Some(value.to_string());
    }
    if let Some(values) = value.as_array() {
        return values.first().and_then(scalar_string);
    }
    if let Some(object) = value.as_object() {
        for key in ["name", "slug", "title", "label", "value"] {
            if let Some(value) = object.get(key).and_then(Value::as_str) {
                return Some(value.to_string());
            }
        }
    }
    None
}

fn string_field(object: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|key| object.get(*key).and_then(scalar_string))
}

fn number_field(object: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<u64> {
    keys.iter().find_map(|key| {
        object.get(*key).and_then(|value| {
            value
                .as_u64()
                .or_else(|| value.as_i64().map(|number| number.max(0) as u64))
                .or_else(|| value.as_f64().map(|number| number.max(0.0) as u64))
                .or_else(|| value.as_str().and_then(|text| text.parse::<u64>().ok()))
        })
    })
}

fn bool_field(object: &serde_json::Map<String, Value>, keys: &[&str]) -> bool {
    keys.iter()
        .any(|key| object.get(*key).and_then(Value::as_bool).unwrap_or(false))
}

fn creator_fields(
    object: &serde_json::Map<String, Value>,
    web_base: &str,
) -> (String, String, Option<String>) {
    let user = object
        .get("user")
        .or_else(|| object.get("creator"))
        .and_then(Value::as_object);
    if let Some(user) = user {
        let username = string_field(user, &["username", "handle", "slug"]);
        let display = string_field(user, &["display_name", "displayName", "name"]);
        let handle = username
            .as_deref()
            .map(|value| {
                if value.starts_with('@') {
                    value.to_string()
                } else {
                    format!("@{value}")
                }
            })
            .or_else(|| display.clone())
            .unwrap_or_else(|| "TONE3000 creator".to_string());
        let avatar = ["avatar_url", "avatarUrl", "avatar", "image_url", "imageUrl"]
            .iter()
            .find_map(|key| user.get(*key).and_then(|value| asset_url(value, web_base)));
        return (display.unwrap_or_else(|| handle.clone()), handle, avatar);
    }
    if let Some(creator) = object.get("creator").and_then(Value::as_str) {
        return (
            creator.to_string(),
            if creator.starts_with('@') {
                creator.to_string()
            } else {
                format!("@{creator}")
            },
            None,
        );
    }
    (
        "TONE3000 creator".to_string(),
        "@tone3000".to_string(),
        None,
    )
}

fn asset_url(value: &Value, web_base: &str) -> Option<String> {
    if let Some(path) = value.as_str() {
        return resolve_asset(path, web_base);
    }
    if let Some(object) = value.as_object() {
        for key in ["url", "src", "path", "href", "image_url", "imageUrl"] {
            if let Some(path) = object.get(key).and_then(Value::as_str) {
                if let Some(url) = resolve_asset(path, web_base) {
                    return Some(url);
                }
            }
        }
    }
    if let Some(items) = value.as_array() {
        return items.iter().find_map(|item| asset_url(item, web_base));
    }
    None
}

fn resolve_asset(value: &str, web_base: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    if value.starts_with("https://") || value.starts_with("http://") {
        return Some(value.to_string());
    }
    if value.starts_with("//") {
        return Some(format!("https:{value}"));
    }
    if value.starts_with('/') {
        return Some(format!("{}{}", web_base.trim_end_matches('/'), value));
    }
    Some(format!("{}/{}", web_base.trim_end_matches('/'), value))
}

fn tone_from_value(value: &Value, rank: usize, web_base: &str) -> Option<ToneDto> {
    let object = value.as_object()?;
    let id = string_field(object, &["id", "tone_id", "uuid"])?;
    let title = string_field(object, &["title", "name", "tone_name"])
        .unwrap_or_else(|| format!("TONE3000 tone {id}"));
    let description =
        string_field(object, &["description", "summary", "notes"]).unwrap_or_default();
    let gear = normalize_gear(
        &string_field(object, &["gear", "gears", "gear_type", "type"])
            .unwrap_or_else(|| "amp".into()),
    );
    let format = normalize_format(
        &string_field(object, &["format", "platform", "file_format"])
            .unwrap_or_else(|| "nam".into()),
    );
    let architecture = normalize_architecture(
        &string_field(object, &["architecture", "architecture_version", "arch"])
            .unwrap_or_else(|| "2".into()),
    );
    let (creator, creator_handle, creator_avatar_url) = creator_fields(object, web_base);
    let image_url = [
        "image_url",
        "imageUrl",
        "image",
        "thumbnail_url",
        "thumbnailUrl",
        "photo_url",
        "photoUrl",
        "tone_image",
        "toneImage",
        "cover_url",
        "coverUrl",
    ]
    .iter()
    .find_map(|key| {
        object
            .get(*key)
            .and_then(|value| asset_url(value, web_base))
    })
    .or_else(|| {
        object
            .get("images")
            .and_then(|value| asset_url(value, web_base))
    });
    let license = string_field(object, &["license", "license_type", "licence"])
        .unwrap_or_else(|| "T3K".to_string());
    let tone_url = string_field(object, &["tone_url", "url", "html_url", "permalink"])
        .map(|value| {
            if value.starts_with("http://") || value.starts_with("https://") {
                value
            } else {
                format!("{web_base}/tones/{id}")
            }
        })
        .unwrap_or_else(|| format!("{web_base}/tones/{id}"));
    let models_count = number_field(
        object,
        &["models_count", "model_count", "modelsCount", "num_models"],
    )
    .map(|value| value as usize)
    .unwrap_or_else(|| {
        let a1 = number_field(object, &["a1_models_count", "a1_models"]).unwrap_or(0);
        let a2 = number_field(object, &["a2_models_count", "a2_models"]).unwrap_or(0);
        let ir = number_field(object, &["irs_count", "ir_count"]).unwrap_or(0);
        (a1 + a2 + ir) as usize
    });
    let size_bytes = number_field(object, &["size", "size_bytes", "file_size", "bytes"]);
    let added_at = string_field(
        object,
        &[
            "created_at",
            "createdAt",
            "published_at",
            "publishedAt",
            "updated_at",
        ],
    )
    .unwrap_or_default();
    let _ = bool_field(object, &["favorited", "is_favorite", "downloaded"]);

    Some(ToneDto {
        id,
        rank,
        title,
        creator,
        creator_handle,
        gear,
        format,
        architecture,
        description,
        tone_url,
        image_url,
        creator_avatar_url,
        license,
        models: Vec::new(),
        models_count,
        size_bytes,
        added_at,
        palette: PALETTES[rank.saturating_sub(1) % PALETTES.len()].to_string(),
    })
}

fn model_from_value(value: &Value, tone_format: &str) -> Option<ModelDto> {
    let object = value.as_object()?;
    let id = string_field(object, &["id", "model_id", "uuid"])?;
    let name = string_field(object, &["name", "title", "model_name"])
        .unwrap_or_else(|| format!("Model {id}"));
    let format = normalize_format(
        &string_field(object, &["format", "platform"]).unwrap_or_else(|| tone_format.to_string()),
    );
    let architecture = string_field(object, &["architecture", "architecture_version", "arch"])
        .map(|value| normalize_architecture(&value));
    let size_bytes =
        number_field(object, &["size", "size_bytes", "file_size", "bytes"]).unwrap_or(0);
    let sample_rate = number_field(object, &["sample_rate", "sampleRate", "samplerate"])
        .map(|value| value as u32);
    Some(ModelDto {
        id,
        name,
        format,
        architecture,
        size_bytes,
        sample_rate,
    })
}

fn normalize_gear(value: &str) -> String {
    let normalized = value
        .trim()
        .to_ascii_lowercase()
        .replace(['_', ' ', '&'], "-");
    match normalized.as_str() {
        "amp" => "amp",
        "amp-cab" | "ampcab" | "amp---cab" => "amp-cab",
        "pedal" => "pedal",
        "outboard" => "outboard",
        "experimental" => "experimental",
        "cab" | "cabinet" => "cab",
        "space" => "space",
        other => {
            if other.contains("amp") && (other.contains("cab") || other.contains("cabinet")) {
                "amp-cab"
            } else if other.contains("pedal") {
                "pedal"
            } else if other.contains("outboard") {
                "outboard"
            } else if other.contains("cab") {
                "cab"
            } else {
                "experimental"
            }
        }
    }
    .to_string()
}

fn normalize_format(value: &str) -> String {
    let normalized = value.trim().to_ascii_lowercase();
    if normalized.contains("ir") || normalized.contains("wav") {
        "ir".to_string()
    } else {
        "nam".to_string()
    }
}

fn normalize_architecture(value: &str) -> String {
    let normalized = value.trim().to_ascii_lowercase();
    if normalized.contains("1") {
        "A1".to_string()
    } else if normalized.contains("2") || normalized.contains("custom") {
        "A2".to_string()
    } else if normalized.starts_with('a') {
        normalized.to_ascii_uppercase()
    } else {
        "A2".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn mock_server(
        responses: Vec<(u16, &'static str, Vec<u8>)>,
    ) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let base = format!("http://127.0.0.1:{port}");
        let handle = tokio::spawn(async move {
            let mut requests = Vec::new();
            for (status, content_type, body) in responses {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buffer = [0u8; 8192];
                let count = socket.read(&mut buffer).await.unwrap();
                requests.push(String::from_utf8_lossy(&buffer[..count]).to_string());
                let response = if status == 302 {
                    "HTTP/1.1 302 Found\r\nLocation: /files/model.nam\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
                } else {
                    format!(
                        "HTTP/1.1 {status} OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    )
                };
                let mut bytes = response.into_bytes();
                bytes.extend(body);
                socket.write_all(&bytes).await.unwrap();
                socket.shutdown().await.unwrap();
            }
            requests
        });
        (base, handle)
    }

    #[tokio::test]
    async fn lists_and_maps_tones_from_the_api() {
        let (base, _server) = mock_server(vec![(
            200,
            "application/json",
            br#"{"data":[{"id":42,"title":"Amber Ford","gear":"amp_cab","format":"nam","architecture":2,"user":{"username":"nightowl"},"models_count":3}]}"#.to_vec(),
        )])
        .await;
        let client = Tone3000Client::with_bases(&base, &base).unwrap();
        let tones = client
            .list_tones("token", ToneListKind::Trending, None, 1, 24)
            .await
            .unwrap();
        assert_eq!(tones.len(), 1);
        assert_eq!(tones[0].id, "42");
        assert_eq!(tones[0].gear, "amp-cab");
        assert_eq!(tones[0].creator_handle, "@nightowl");
        assert_eq!(tones[0].models_count, 3);
    }

    #[tokio::test]
    async fn fetches_a_tone_with_its_models() {
        let (base, _server) = mock_server(vec![
            (
                200,
                "application/json",
                br#"{"id":42,"title":"Amber Ford","format":"nam","user":{"username":"nightowl"}}"#
                    .to_vec(),
            ),
            (
                200,
                "application/json",
                br#"{"data":[{"id":7,"name":"Amber Standard","size":294425,"architecture":2}]}"#
                    .to_vec(),
            ),
        ])
        .await;
        let client = Tone3000Client::with_bases(&base, &base).unwrap();
        let tone = client.get_tone("token", "42").await.unwrap();
        assert_eq!(tone.id, "42");
        assert_eq!(tone.models.len(), 1);
        assert_eq!(tone.models[0].id, "7");
        assert_eq!(tone.models[0].size_bytes, 294425);
    }

    #[tokio::test]
    async fn falls_back_to_a1_models_when_a2_is_empty() {
        let (base, _server) = mock_server(vec![
            (
                200,
                "application/json",
                br#"{"id":42,"title":"Legacy","format":"nam","user":{"username":"nightowl"}}"#
                    .to_vec(),
            ),
            (200, "application/json", br#"{"data":[]}"#.to_vec()),
            (
                200,
                "application/json",
                br#"{"data":[{"id":9,"name":"Legacy A1","size":120000,"architecture":1}]}"#
                    .to_vec(),
            ),
        ])
        .await;
        let client = Tone3000Client::with_bases(&base, &base).unwrap();
        let tone = client.get_tone("token", "42").await.unwrap();
        assert_eq!(tone.models.len(), 1);
        assert_eq!(tone.models[0].architecture.as_deref(), Some("A1"));
    }

    #[tokio::test]
    async fn server_errors_are_retryable_but_forbidden_is_not() {
        let (base, _server) = mock_server(vec![(503, "application/json", b"{}".to_vec())]).await;
        let client = Tone3000Client::with_bases(&base, &base).unwrap();
        let error = client.get_tone("token", "42").await.unwrap_err();
        assert!(matches!(error, Tone3000Error::Server(_)), "{error}");
        assert!(error.retryable());

        let (base, _server) = mock_server(vec![(403, "application/json", b"{}".to_vec())]).await;
        let client = Tone3000Client::with_bases(&base, &base).unwrap();
        let error = client.get_tone("token", "42").await.unwrap_err();
        assert!(!error.retryable(), "{error}");
    }

    #[tokio::test]
    async fn does_not_fall_back_to_a1_when_a2_errors() {
        let (base, server) = mock_server(vec![
            (
                200,
                "application/json",
                br#"{"id":42,"title":"Broken","format":"nam","user":{"username":"nightowl"}}"#
                    .to_vec(),
            ),
            (500, "application/json", br#"{"error":"boom"}"#.to_vec()),
        ])
        .await;
        let client = Tone3000Client::with_bases(&base, &base).unwrap();
        let error = client.get_tone("token", "42").await.unwrap_err();
        assert!(
            matches!(error, Tone3000Error::Api(_) | Tone3000Error::Server(_)),
            "{error}"
        );
        let requests = server.await.unwrap();
        assert_eq!(requests.len(), 2);
        assert!(!requests[1].contains("architecture=1"));
    }

    #[tokio::test]
    async fn downloads_a_model_and_follows_a_redirect() {
        let (base, server) = mock_server(vec![
            (302, "text/plain", Vec::new()),
            (200, "application/octet-stream", b"nam-bytes".to_vec()),
        ])
        .await;
        let client = Tone3000Client::with_bases(&base, &base).unwrap();
        let model = ModelDownloadInfo {
            url: "/files/model.nam".into(),
            name: "Amber Standard".into(),
            format: "nam".into(),
            architecture: Some("A2".into()),
            size_bytes: None,
        };
        let bytes = client.download_model("token", &model, 1024).await.unwrap();
        assert_eq!(bytes, b"nam-bytes");
        let requests = server.await.unwrap();
        assert!(requests[0]
            .to_ascii_lowercase()
            .contains("authorization: bearer token"));
        assert!(requests[1]
            .to_ascii_lowercase()
            .contains("authorization: bearer token"));
    }

    #[tokio::test]
    async fn streams_a_download_to_a_file() {
        let (base, _server) = mock_server(vec![(
            200,
            "application/octet-stream",
            b"nam-bytes".to_vec(),
        )])
        .await;
        let client = Tone3000Client::with_bases(&base, &base).unwrap();
        let model = ModelDownloadInfo {
            url: format!("{base}/files/model.nam"),
            name: "Amber Standard".into(),
            format: "nam".into(),
            architecture: Some("A2".into()),
            size_bytes: None,
        };
        let directory =
            std::env::temp_dir().join(format!("tone3000-stream-{}", std::process::id()));
        let path = directory.join("model.nam.part");
        let downloaded = client
            .download_model_to("token", &model, 1024, &path)
            .await
            .unwrap();
        assert_eq!(downloaded.bytes, 9);
        assert_eq!(std::fs::read(&path).unwrap(), b"nam-bytes");
        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[tokio::test]
    async fn rejected_download_size_creates_no_file() {
        let (base, _server) = mock_server(vec![(
            200,
            "application/octet-stream",
            b"nam-bytes".to_vec(),
        )])
        .await;
        let client = Tone3000Client::with_bases(&base, &base).unwrap();
        let model = ModelDownloadInfo {
            url: format!("{base}/files/model.nam"),
            name: "Amber Standard".into(),
            format: "nam".into(),
            architecture: Some("A2".into()),
            size_bytes: None,
        };
        let directory = std::env::temp_dir().join(format!("tone3000-cap-{}", std::process::id()));
        let path = directory.join("model.nam.part");
        let error = client
            .download_model_to("token", &model, 4, &path)
            .await
            .unwrap_err();
        assert!(matches!(error, Tone3000Error::TooLarge), "{error}");
        assert!(!path.exists());
    }

    #[test]
    fn normalizes_api_variants() {
        assert_eq!(normalize_gear("Amp + Cab"), "amp-cab");
        assert_eq!(normalize_gear("amp_cab"), "amp-cab");
        assert_eq!(normalize_gear("pedal"), "pedal");
        assert_eq!(normalize_format("WAV"), "ir");
        assert_eq!(normalize_format("nam"), "nam");
        assert_eq!(normalize_architecture("1"), "A1");
        assert_eq!(normalize_architecture("2"), "A2");
        assert_eq!(normalize_architecture("custom"), "A2");
    }

    #[test]
    fn maps_a_tone_payload() {
        let value = serde_json::json!({
            "id": 42,
            "title": "Amber Ford",
            "description": "A lead profile",
            "gear": "amp_cab",
            "format": "nam",
            "architecture": 2,
            "user": {
                "username": "nightowl",
                "display_name": "Night Owl",
                "avatar_url": "https://assets.tone3000.com/avatars/nightowl.png"
            },
            "image_url": "/images/amber-ford.jpg",
            "license": "T3K",
            "models_count": 3,
            "created_at": "2026-12-01T00:00:00Z"
        });
        let tone = tone_from_value(&value, 1, "https://www.tone3000.com").unwrap();
        assert_eq!(tone.id, "42");
        assert_eq!(tone.gear, "amp-cab");
        assert_eq!(tone.creator_handle, "@nightowl");
        assert_eq!(tone.creator, "Night Owl");
        assert_eq!(tone.architecture, "A2");
        assert_eq!(tone.models_count, 3);
        assert_eq!(tone.palette, "orange");
        assert_eq!(tone.tone_url, "https://www.tone3000.com/tones/42");
        assert_eq!(
            tone.image_url.as_deref(),
            Some("https://www.tone3000.com/images/amber-ford.jpg")
        );
        assert_eq!(
            tone.creator_avatar_url.as_deref(),
            Some("https://assets.tone3000.com/avatars/nightowl.png")
        );
    }

    #[test]
    fn ignores_a_payload_without_an_id() {
        assert!(tone_from_value(&serde_json::json!({"title": "nope"}), 1, "https://x").is_none());
    }

    #[test]
    fn accepts_flat_and_wrapped_lists() {
        let flat = serde_json::json!([{"id": 1}, {"id": 2}]);
        let wrapped = serde_json::json!({"data": [{"id": 1}]});
        assert_eq!(array_items(&flat).len(), 2);
        assert_eq!(array_items(&wrapped).len(), 1);
    }
}
