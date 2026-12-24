import re

SECRET_KEYS = {
    "authorization",
    "cookie",
    "set-cookie",
    "x-api-key",
    "api-key",
    "password",
    "token",
    "secret",
    "gemini_api_key",
}


def redact(value):
    if isinstance(value, dict):
        return {
            key: "[REDACTED]"
            if key.lower().replace("-", "_") in SECRET_KEYS
            else redact(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [redact(item) for item in value]
    if isinstance(value, str):
        return re.sub(
            r"(?i)(bearer\s+|api[_-]?key\s*[=:]\s*)[^\s,]+", r"\1[REDACTED]", value
        )
    return value
