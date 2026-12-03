//! # HTTP 请求工具
//!
//! 请求体解析、查询参数读取、同源校验。这些函数与业务无关，
//! 单独成模块便于复用与测试。

use std::collections::HashMap;

use serde::de::DeserializeOwned;
use worker::wasm_bindgen::JsCast;
use worker::{Request, js_sys, wasm_bindgen_futures::JsFuture, web_sys};

/// JSON 请求体大小上限（64 KiB），防止异常大包消耗 Wasm 线性内存。
pub(crate) const MAX_JSON_BODY_BYTES: usize = 64 * 1024;

/// 流式读取并反序列化 JSON 请求体：逐块累计字节数，一旦超限立即中止读取流。
pub(crate) async fn read_json<T: DeserializeOwned>(req: &mut Request) -> Result<T, String> {
    if let Ok(Some(raw_len)) = req.headers().get("Content-Length")
        && let Ok(len) = raw_len.trim().parse::<usize>()
        && len > MAX_JSON_BODY_BYTES
    {
        return Err("请求体过大（上限 64 KiB）".to_string());
    }

    let Some(body) = req.inner().body() else {
        return Err("请求体不是合法 JSON：请求体为空".to_string());
    };
    let reader = web_sys::ReadableStreamDefaultReader::new(&body)
        .map_err(|_| "读取请求体失败：无法创建流读取器".to_string())?;

    let mut buffer = Vec::new();
    loop {
        let step = JsFuture::from(reader.read())
            .await
            .map_err(|err| format!("读取请求体失败：{err:?}"))?;
        let done = js_sys::Reflect::get(&step, &"done".into())
            .ok()
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        if done {
            break;
        }
        let value = js_sys::Reflect::get(&step, &"value".into())
            .map_err(|_| "读取请求体失败：分块无效".to_string())?;
        let chunk: js_sys::Uint8Array = value
            .dyn_into()
            .map_err(|_| "读取请求体失败：分块不是字节数组".to_string())?;
        let chunk_len = chunk.byte_length() as usize;
        if buffer.len().saturating_add(chunk_len) > MAX_JSON_BODY_BYTES {
            let _ = reader.cancel();
            return Err("请求体过大（上限 64 KiB）".to_string());
        }
        let offset = buffer.len();
        buffer.resize(offset + chunk_len, 0);
        chunk.copy_to(&mut buffer[offset..]);
    }

    serde_json::from_slice::<T>(&buffer).map_err(|err| format!("请求体不是合法 JSON：{err}"))
}

/// 解析 URL 查询参数（重复键取第一个）。
pub(crate) fn query_map(req: &Request) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Ok(url) = req.url()
        && let Some(query) = url.query()
    {
        for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
            out.entry(key.to_string()).or_insert(value.to_string());
        }
    }
    out
}

/// 取查询参数并解析成 `i64`。
pub(crate) fn query_i64(params: &HashMap<String, String>, key: &str) -> Option<i64> {
    params.get(key).and_then(|v| v.trim().parse().ok())
}

/// 取查询参数并解析成 `u32`。
pub(crate) fn query_u32(params: &HashMap<String, String>, key: &str) -> Option<u32> {
    params.get(key).and_then(|v| v.trim().parse().ok())
}

/// 取查询参数原始文本。
pub(crate) fn query_str<'a>(params: &'a HashMap<String, String>, key: &str) -> Option<&'a str> {
    params
        .get(key)
        .map(|v| v.as_str())
        .filter(|v| !v.is_empty())
}
