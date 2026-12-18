use crate::storage::AppSettings;
use serde_json::json;
use std::time::Duration;

#[derive(Debug, Clone, Default)]
pub(crate) struct TelegramNotifyConfig {
  pub(crate) enabled: bool,
  pub(crate) bot_token: String,
  pub(crate) chat_ids: String,
  pub(crate) api_base: String,
  pub(crate) proxy_url: String,
  pub(crate) include_preview: bool,
}

impl TelegramNotifyConfig {
  pub fn from_settings(settings: &AppSettings) -> Self {
    Self {
      enabled: settings.telegram_notify_enabled,
      bot_token: settings.telegram_bot_token.trim().to_string(),
      chat_ids: settings.telegram_chat_ids.trim().to_string(),
      api_base: settings.telegram_api_base.trim().to_string(),
      proxy_url: settings.telegram_proxy_url.trim().to_string(),
      include_preview: settings.telegram_include_preview,
    }
  }

  pub fn is_ready(&self) -> bool {
    self.enabled
      && !self.bot_token.trim().is_empty()
      && !self.chat_ids.trim().is_empty()
  }

  fn endpoint_base(&self) -> String {
    let raw = self.api_base.trim();
    if raw.is_empty() || validate_api_base(raw).is_err() {
      "https://api.telegram.org".to_string()
    } else {
      raw.trim_end_matches('/').to_string()
    }
  }
}

pub(crate) fn parse_chat_ids(raw: &str) -> Vec<String> {
  raw
    .split(|c: char| c == ',' || c == ';' || c == '，' || c == '；' || c.is_whitespace())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(str::to_string)
    .collect()
}

pub(crate) fn validate_api_base(raw: &str) -> Result<(), String> {
  let trimmed = raw.trim();
  if trimmed.is_empty() {
    return Ok(());
  }
  let parsed = url::Url::parse(trimmed)
    .map_err(|_| "Telegram API 地址格式无效".to_string())?;
  if !matches!(parsed.scheme(), "http" | "https") {
    return Err("Telegram API 地址必须以 http:// 或 https:// 开头".to_string());
  }
  let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
  if host == "web.telegram.org"
    || host == "t.me"
    || host.ends_with(".t.me")
    || host == "telegram.me"
    || host == "telegram.dog"
    || parsed.fragment().is_some()
    || parsed.query().is_some()
  {
    return Err(
      "这里要填 Bot API 地址（默认 https://api.telegram.org），不是 Telegram 网页地址".to_string(),
    );
  }
  Ok(())
}

pub(crate) fn validate_proxy_url(raw: &str) -> Result<(), String> {
  let trimmed = raw.trim();
  if trimmed.is_empty() {
    return Ok(());
  }
  let parsed = url::Url::parse(trimmed)
    .map_err(|_| "Telegram 代理地址格式无效".to_string())?;
  if !matches!(parsed.scheme(), "http" | "https") {
    return Err(
      "Telegram 代理只支持 http:// 或 https://（例如 http://127.0.0.1:7890）".to_string(),
    );
  }
  Ok(())
}

fn redact_secret(text: &str, secret: &str) -> String {
  let secret = secret.trim();
  if secret.is_empty() {
    return text.to_string();
  }
  text.replace(secret, "***")
}

fn build_client(config: &TelegramNotifyConfig) -> Result<reqwest::Client, String> {
  let mut builder = crate::platform::new_reqwest_client_builder()
    .user_agent("Diehao-Notify/1.0")
    .connect_timeout(Duration::from_secs(8))
    .timeout(Duration::from_secs(15));
  let proxy = config.proxy_url.trim();
  if !proxy.is_empty() {
    validate_proxy_url(proxy)?;
    let parsed = reqwest::Proxy::all(proxy)
      .map_err(|err| format!("Telegram 代理地址无效: {err}"))?;
    builder = builder.no_proxy().proxy(parsed);
  }
  builder
    .build()
    .map_err(|err| format!("初始化 Telegram 网络客户端失败: {err}"))
}

pub(crate) fn format_reply_text(kind: &str, title: &str, body: &str, include_preview: bool) -> String {
  let icon = match kind {
    "group" => "👥",
    "alert" => "⚠️",
    "test" => "🧪",
    _ => "💬",
  };
  let title = title.trim();
  let title = if title.is_empty() { "叠号通知" } else { title };
  let body = body.trim();
  let text = if include_preview && !body.is_empty() {
    format!("{icon} {title}\n{body}")
  } else {
    format!("{icon} {title}")
  };
  text
}

fn split_text_chunks(text: &str, max_chars: usize) -> Vec<String> {
  let max_chars = max_chars.max(1);
  let chars: Vec<char> = text.chars().collect();
  if chars.len() <= max_chars {
    return vec![text.to_string()];
  }
  let mut chunks = Vec::new();
  let mut start = 0;
  while start < chars.len() {
    let end = (start + max_chars).min(chars.len());
    chunks.push(chars[start..end].iter().collect());
    start = end;
  }
  chunks
}

pub(crate) async fn send_text(config: &TelegramNotifyConfig, text: &str) -> Result<(), String> {
  let token = config.bot_token.trim();
  if token.is_empty() {
    return Err("请填写 Telegram Bot Token".to_string());
  }
  let chats = parse_chat_ids(&config.chat_ids);
  if chats.is_empty() {
    return Err("请填写 Telegram Chat ID".to_string());
  }
  let client = build_client(config)?;
  let base = config.endpoint_base();
  let url = format!("{base}/bot{token}/sendMessage");
  let chunks = split_text_chunks(text, 4000);
  let mut errors = Vec::new();
  for chat_id in chats {
    for chunk in &chunks {
      let payload = json!({
        "chat_id": chat_id,
        "text": chunk,
        "disable_web_page_preview": true,
      });
      let result = client.post(&url).json(&payload).send().await;
      let response = match result {
        Ok(resp) => resp,
        Err(err) => {
          errors.push(redact_secret(
            &format!("Telegram 请求失败（{chat_id}）: {err}"),
            token,
          ));
          continue;
        }
      };
      let status = response.status();
      let body = response.text().await.unwrap_or_default();
      let parsed = serde_json::from_str::<serde_json::Value>(&body).ok();
      let ok = parsed
        .as_ref()
        .and_then(|value| value.get("ok"))
        .and_then(|value| value.as_bool());
      if status.is_success() && ok != Some(false) {
        continue;
      }
      let description = parsed
        .as_ref()
        .and_then(|value| value.get("description"))
        .and_then(|value| value.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| body.chars().take(240).collect());
      errors.push(redact_secret(
        &format!("Telegram 返回 HTTP {}（{chat_id}）: {}", status.as_u16(), description),
        token,
      ));
    }
  }
  if errors.is_empty() {
    Ok(())
  } else {
    Err(errors.join("；"))
  }
}

pub(crate) async fn send_reply_notification(
  config: &TelegramNotifyConfig,
  kind: &str,
  title: &str,
  body: &str,
) -> Result<(), String> {
  if !config.is_ready() {
    return Ok(());
  }
  let text = format_reply_text(kind, title, body, config.include_preview);
  send_text(config, &text).await
}

pub(crate) async fn send_test(config: &TelegramNotifyConfig) -> Result<(), String> {
  let text = format_reply_text(
    "test",
    "我是 叠号（测试）",
    "Telegram 通知已连通。所有账号的回复会以「我是 账号名」开头实时汇总到这里。",
    config.include_preview,
  );
  send_text(config, &text).await
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn parses_multiple_chat_ids() {
    assert_eq!(
      parse_chat_ids("123456, -1001234567890；@my_channel\n789"),
      vec!["123456", "-1001234567890", "@my_channel", "789"]
    );
    assert!(parse_chat_ids("  , ;  ").is_empty());
  }

  #[test]
  fn formats_reply_with_icon_and_preview() {
    let text = format_reply_text("direct", "Muse · account-a", "收到新回复", true);
    assert_eq!(text, "💬 Muse · account-a\n收到新回复");
  }

  #[test]
  fn formats_reply_without_preview() {
    let text = format_reply_text("group", "群名 · 成员", "内容", false);
    assert_eq!(text, "👥 群名 · 成员");
  }

  #[test]
  fn redacts_bot_token_from_errors() {
    let message = redact_secret("request to /bot123:ABC/sendMessage failed", "123:ABC");
    assert_eq!(message, "request to /bot***/sendMessage failed");
  }

  #[test]
  fn validates_api_base_and_rejects_web_client_urls() {
    assert!(validate_api_base("").is_ok());
    assert!(validate_api_base("https://api.telegram.org").is_ok());
    assert!(validate_api_base("https://tg.example.com").is_ok());
    assert!(validate_api_base("https://web.telegram.org/k/#@example_bot").is_err());
    assert!(validate_api_base("https://t.me/example_bot").is_err());
    assert!(validate_proxy_url("http://127.0.0.1:7890").is_ok());
    assert!(validate_proxy_url("socks5://127.0.0.1:1080").is_err());
  }

  #[test]
  fn splits_very_long_messages_into_chunks() {
    let text = format_reply_text("direct", "title", &"x".repeat(5000), true);
    let chunks = split_text_chunks(&text, 4000);
    assert_eq!(chunks.len(), 2);
    assert_eq!(
      chunks.iter().map(|chunk| chunk.chars().count()).sum::<usize>(),
      text.chars().count()
    );
    assert!(chunks.iter().all(|chunk| chunk.chars().count() <= 4000));
  }

  #[tokio::test]
  async fn sends_message_to_configured_api() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
      .await
      .expect("bind mock telegram api");
    let addr = listener.local_addr().expect("mock api address");
    let server = tokio::spawn(async move {
      let (mut socket, _) = listener.accept().await.expect("accept request");
      let mut data = Vec::new();
      let mut buf = [0u8; 4096];
      loop {
        let n = socket.read(&mut buf).await.expect("read request");
        if n == 0 {
          break;
        }
        data.extend_from_slice(&buf[..n]);
        if let Some(head_end) = data.windows(4).position(|w| w == b"\r\n\r\n") {
          let headers = String::from_utf8_lossy(&data[..head_end]).to_string();
          let content_length = headers
            .lines()
            .find_map(|line| {
              let (name, value) = line.split_once(':')?;
              if name.eq_ignore_ascii_case("content-length") {
                value.trim().parse::<usize>().ok()
              } else {
                None
              }
            })
            .unwrap_or(0);
          if data.len() >= head_end + 4 + content_length {
            break;
          }
        }
      }
      socket
        .write_all(
          b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}",
        )
        .await
        .expect("write response");
      String::from_utf8_lossy(&data).to_string()
    });

    let config = TelegramNotifyConfig {
      enabled: true,
      bot_token: "123:ABC".to_string(),
      chat_ids: "42".to_string(),
      api_base: format!("http://{addr}"),
      proxy_url: String::new(),
      include_preview: true,
    };
    send_text(&config, "hello").await.expect("send to mock api");
    let request = server.await.expect("mock api task");
    assert!(request.starts_with("POST /bot123:ABC/sendMessage"));
    assert!(request.contains("\"chat_id\":\"42\""));
    assert!(request.contains("\"text\":\"hello\""));
  }
}
