use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToneDto {
    pub id: String,
    pub rank: usize,
    pub title: String,
    pub creator: String,
    pub creator_handle: String,
    pub gear: String,
    pub format: String,
    pub architecture: String,
    pub description: String,
    pub tone_url: String,
    pub image_url: Option<String>,
    pub creator_avatar_url: Option<String>,
    pub license: String,
    pub models: Vec<ModelDto>,
    pub models_count: usize,
    pub size_bytes: Option<u64>,
    pub added_at: String,
    pub palette: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDto {
    pub id: String,
    pub name: String,
    pub format: String,
    pub architecture: Option<String>,
    pub size_bytes: u64,
    pub sample_rate: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRecord {
    pub id: String,
    pub tone_id: String,
    pub model_id: String,
    pub tone_title: String,
    pub model_name: String,
    pub creator_handle: String,
    pub format: String,
    pub target: Option<String>,
    pub slot: Option<usize>,
    pub downloaded_at: String,
    pub path: String,
    pub bytes: usize,
    pub license: String,
}

#[derive(Debug, Clone, Default)]
pub struct CallbackParams {
    pub code: Option<String>,
    pub state: Option<String>,
    pub tone_id: Option<String>,
    pub canceled: bool,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct TokenSet {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: u64,
    pub token_type: Option<String>,
    pub scope: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct UserProfile {
    pub username: Option<String>,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToneListKind {
    Trending,
    Latest,
    Favorited,
    Downloaded,
    Created,
}

impl ToneListKind {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "trending" | "popular" => Some(Self::Trending),
            "latest" => Some(Self::Latest),
            "favorited" | "favorites" => Some(Self::Favorited),
            "downloaded" => Some(Self::Downloaded),
            "created" => Some(Self::Created),
            _ => None,
        }
    }

    pub fn as_path(self) -> &'static str {
        match self {
            Self::Trending => "trending",
            Self::Latest => "latest",
            Self::Favorited => "favorited",
            Self::Downloaded => "downloaded",
            Self::Created => "created",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ModelDownloadInfo {
    pub url: String,
    pub name: String,
    pub format: String,
    pub architecture: Option<String>,
    pub size_bytes: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct DownloadedModel {
    pub info: ModelDownloadInfo,
    pub bytes: Vec<u8>,
}
