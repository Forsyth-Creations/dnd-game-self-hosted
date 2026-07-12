//! Framework-agnostic HTTP request/response types.
//!
//! The binary crates translate their own framework's types (axum on the host,
//! picoserve on the device) to and from these, so [`crate::router::handle`] is the
//! single source of truth for routing and behavior.

use alloc::string::{String, ToString};
use alloc::vec::Vec;

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Put,
    Delete,
    Other,
}

impl Method {
    pub fn parse(s: &str) -> Method {
        match s.to_ascii_uppercase().as_str() {
            "GET" => Method::Get,
            "POST" => Method::Post,
            "PUT" => Method::Put,
            "DELETE" => Method::Delete,
            _ => Method::Other,
        }
    }
}

/// A buffered request handed to [`crate::router::handle`]. Big streaming bodies
/// (map uploads) are handled in the adapters and never arrive here.
pub struct Request<'a> {
    pub method: Method,
    /// Path without the query string, e.g. `/api/bag/3`.
    pub path: &'a str,
    /// Bearer token from the `Authorization` header, if present.
    pub token: Option<&'a str>,
    /// Raw request body (JSON for our endpoints).
    pub body: &'a [u8],
}

impl<'a> Request<'a> {
    pub fn body_json<T: serde::de::DeserializeOwned>(&self) -> Result<T, Response> {
        serde_json::from_slice(self.body).map_err(|_| Response::bad_request("invalid JSON body"))
    }
}

pub enum ResponseBody {
    Empty,
    Json(String),
    Text(String),
    /// Bytes with an explicit content type (small assets).
    Bytes { content_type: String, data: Vec<u8> },
    /// Instructs the adapter to stream a file from [`crate::Storage`] at `path`.
    /// Used for map downloads so nothing multi-MB is buffered in RAM.
    File { content_type: String, path: String },
}

pub struct Response {
    pub status: u16,
    pub body: ResponseBody,
}

/// Shape of every JSON error body: `{"error":"..."}`.
#[derive(Serialize)]
struct ErrorBody<'a> {
    error: &'a str,
}

impl Response {
    pub fn json<T: Serialize>(status: u16, value: &T) -> Response {
        match serde_json::to_string(value) {
            Ok(s) => Response {
                status,
                body: ResponseBody::Json(s),
            },
            Err(_) => Response::error(500, "serialization failed"),
        }
    }

    pub fn ok<T: Serialize>(value: &T) -> Response {
        Response::json(200, value)
    }

    /// Wrap an already-serialized JSON string as a response body (e.g. bytes read
    /// straight from storage that are known to be JSON).
    pub fn json_str(status: u16, body: String) -> Response {
        Response {
            status,
            body: ResponseBody::Json(body),
        }
    }

    pub fn no_content() -> Response {
        Response {
            status: 204,
            body: ResponseBody::Empty,
        }
    }

    pub fn error(status: u16, message: &str) -> Response {
        Response::json(status, &ErrorBody { error: message })
    }

    pub fn bad_request(message: &str) -> Response {
        Response::error(400, message)
    }

    pub fn unauthorized() -> Response {
        Response::error(401, "authentication required")
    }

    pub fn forbidden(message: &str) -> Response {
        Response::error(403, message)
    }

    pub fn not_found() -> Response {
        Response::error(404, "not found")
    }

    pub fn conflict(message: &str) -> Response {
        Response::error(409, message)
    }

    pub fn text(status: u16, body: impl Into<String>) -> Response {
        Response {
            status,
            body: ResponseBody::Text(body.into()),
        }
    }

    pub fn file(content_type: impl Into<String>, path: impl Into<String>) -> Response {
        Response {
            status: 200,
            body: ResponseBody::File {
                content_type: content_type.into(),
                path: path.into(),
            },
        }
    }

    /// The `Content-Type` an adapter should send for this response.
    pub fn content_type(&self) -> String {
        match &self.body {
            ResponseBody::Empty => "text/plain".to_string(),
            ResponseBody::Json(_) => "application/json".to_string(),
            ResponseBody::Text(_) => "text/plain; charset=utf-8".to_string(),
            ResponseBody::Bytes { content_type, .. } => content_type.clone(),
            ResponseBody::File { content_type, .. } => content_type.clone(),
        }
    }
}
