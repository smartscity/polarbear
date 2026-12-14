use reqwest::{
    blocking::{RequestBuilder, Response},
    header::{HeaderMap, CONTENT_RANGE},
    StatusCode,
};
use serde::de::DeserializeOwned;
use std::io::Read;

pub(super) const FILE_BYTES: usize = 64 * 1024 * 1024;
pub(super) const JSON_BYTES: usize = 16 * 1024 * 1024;
// Base64 plus JSON line escapes and metadata for a file at the decoded limit.
pub(super) const CONTENT_JSON_BYTES: usize = 96 * 1024 * 1024;
pub(super) const ERROR_BYTES: usize = 64 * 1024;
const ENUMERATION_BYTES: usize = 64 * 1024 * 1024;
const ENUMERATION_ENTRIES: usize = 10_000;
const ENUMERATION_PAGES: usize = 100;
pub(super) const PAGE_SIZE: usize = 100;

/// Snapshot reads never request ranges. An empty file is a complete 200 response.
pub(super) fn complete_get(request: RequestBuilder) -> Result<Response, String> {
    let response = request.send().map_err(|error| error.to_string())?;
    if response.status() != StatusCode::OK || response.headers().contains_key(CONTENT_RANGE) {
        return Err(format!(
            "Provider did not return a complete response ({}). Sync stopped.",
            response.status()
        ));
    }
    Ok(response)
}

pub(super) fn bytes(response: Response, limit: usize) -> Result<Vec<u8>, String> {
    if response.status().is_redirection() {
        return Err("Provider redirected the request. Check the configured host.".into());
    }
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(format!(
            "Provider response exceeds the size limit ({limit} bytes)."
        ));
    }
    let mut body = Vec::new();
    response
        .take(limit as u64 + 1)
        .read_to_end(&mut body)
        .map_err(|error| format!("Could not read provider response: {error}"))?;
    if body.len() > limit {
        return Err(format!(
            "Provider response exceeds the size limit ({limit} bytes)."
        ));
    }
    Ok(body)
}

pub(super) fn json<T: DeserializeOwned>(response: Response, limit: usize) -> Result<T, String> {
    serde_json::from_slice(&bytes(response, limit)?).map_err(|error| error.to_string())
}

/// Bounds retained metadata across pages, including responses that contain no syncable files.
#[derive(Default)]
pub(super) struct EnumerationBudget {
    bytes: usize,
    entries: usize,
    pages: usize,
}

impl EnumerationBudget {
    pub(super) fn read_page<T: DeserializeOwned>(
        &mut self,
        response: Response,
    ) -> Result<T, String> {
        if self.pages == ENUMERATION_PAGES {
            return Err(
                "Provider enumeration exceeds the page limit; no partial tree was accepted.".into(),
            );
        }
        self.pages += 1;
        let body = bytes(response, JSON_BYTES.min(ENUMERATION_BYTES - self.bytes))?;
        self.bytes += body.len();
        serde_json::from_slice(&body).map_err(|error| error.to_string())
    }

    pub(super) fn admit_entries(&mut self, count: usize) -> Result<(), String> {
        if count > ENUMERATION_ENTRIES - self.entries {
            return Err(
                "Provider enumeration exceeds the entry limit; no partial tree was accepted."
                    .into(),
            );
        }
        self.entries += count;
        Ok(())
    }
}

pub(super) fn next_page(current: usize, next: &str) -> Result<Option<usize>, String> {
    if next.is_empty() {
        return Ok(None);
    }
    let page = next
        .parse::<usize>()
        .map_err(|_| "Invalid provider pagination.".to_owned())?;
    if Some(page) != current.checked_add(1) {
        return Err("Provider pagination is not consecutive. No partial tree was accepted.".into());
    }
    Ok(Some(page))
}

/// A missing tree page would turn unchanged local files into proposed deletions.
pub(super) fn gitlab_next_page(
    current: usize,
    headers: &HeaderMap,
    count: usize,
) -> Result<Option<usize>, String> {
    const INVALID: &str = "Inconsistent GitLab pagination. No partial result was accepted.";
    let header = |name: &str| {
        let mut values = headers.get_all(name).iter();
        let value = values
            .next()
            .map(|v| v.to_str().map_err(|_| INVALID))
            .transpose()?;
        if values.next().is_some() {
            return Err(INVALID);
        }
        Ok(value)
    };
    let number = |name: &str| {
        header(name)?
            .map(|s| s.parse::<usize>().map_err(|_| INVALID))
            .transpose()
    };
    if number("x-page")?.is_some_and(|page| page != current) {
        return Err(INVALID.into());
    }
    let total = number("x-total-pages")?;
    if total.is_some_and(|pages| pages < current && !(pages == 0 && current == 1 && count == 0)) {
        return Err(INVALID.into());
    }
    let next = match header("x-next-page")? {
        Some(value) => next_page(current, value)?,
        None => {
            let page_size = number("x-per-page")?.unwrap_or(PAGE_SIZE);
            if page_size == 0 {
                return Err(INVALID.into());
            }
            total
                .map_or(count >= page_size, |pages| current < pages)
                .then_some(current + 1)
        }
    };
    if total.is_some_and(|pages| (current < pages) != next.is_some()) {
        return Err(INVALID.into());
    }
    Ok(next)
}
