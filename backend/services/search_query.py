import unicodedata
from dataclasses import dataclass


@dataclass(frozen=True)
class SearchToken:
    text: str
    case_sensitive: bool
    anchor_start: bool
    anchor_end: bool


def strip_accents_lower(value: str) -> str:
    """Normalise en minuscules et supprime les signes diacritiques (équivalent NFD + \\u0300-\\u036f)."""
    if not value:
        return ""
    decomposed = unicodedata.normalize("NFD", str(value))
    without_marks = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    return without_marks.lower()


def normalize_search_text(value: str) -> str:
    return strip_accents_lower(value).strip()


def parse_library_search_query(raw_query: str | None) -> list[SearchToken]:
    """
    Reprend exactement la syntaxe de recherche avancée de library-view.js :
    - Guillemets "..." : sensible à la casse (conserve les accents tels que saisis)
    - Slash ouvrant /debut, slash fermant fin/, exact /mot/ ou /"Mot"/
    - Sans guillemets : insensible à la casse et aux accents
    """
    raw = raw_query or ""
    tokens: list[SearchToken] = []
    n = len(raw)
    i = 0

    def add_token(txt: str, case_sensitive: bool, anchor_start: bool, anchor_end: bool):
        if not txt:
            return
        normalized = txt if case_sensitive else strip_accents_lower(txt)
        if normalized:
            tokens.append(
                SearchToken(
                    text=normalized,
                    case_sensitive=case_sensitive,
                    anchor_start=anchor_start,
                    anchor_end=anchor_end,
                )
            )

    if '"' not in raw and "/" not in raw:
        trimmed = raw.strip()
        if trimmed:
            add_token(trimmed, False, False, False)
        return tokens

    while i < n:
        while i < n and raw[i].isspace():
            i += 1
        if i >= n:
            break

        anchor_start = False
        anchor_end = False
        case_sensitive = False
        text = ""

        if raw[i] == "/":
            anchor_start = True
            i += 1

            if i < n and raw[i] == '"':
                case_sensitive = True
                i += 1
                close_quote_idx = raw.find('"', i)
                if close_quote_idx != -1:
                    text = raw[i:close_quote_idx]
                    i = close_quote_idx + 1
                    if i < n and raw[i] == "/":
                        anchor_end = True
                        i += 1
                else:
                    text = raw[i:]
                    i = n
                if not anchor_end and text.endswith("/"):
                    anchor_end = True
                    text = text[:-1]
            else:
                close_slash_idx = raw.find("/", i)
                if close_slash_idx != -1:
                    text = raw[i:close_slash_idx]
                    anchor_end = True
                    i = close_slash_idx + 1
                else:
                    next_quote = raw.find('"', i)
                    if next_quote != -1:
                        text = raw[i:next_quote].rstrip()
                        i = next_quote
                    else:
                        text = raw[i:].rstrip()
                        i = n

            add_token(text, case_sensitive, anchor_start, anchor_end)
            continue

        if raw[i] == '"':
            case_sensitive = True
            i += 1
            close_quote_idx = raw.find('"', i)
            if close_quote_idx != -1:
                text = raw[i:close_quote_idx]
                i = close_quote_idx + 1
                if i < n and raw[i] == "/":
                    anchor_end = True
                    i += 1
            else:
                text = raw[i:]
                i = n
            if text.startswith("/"):
                anchor_start = True
                text = text[1:]
            if not anchor_end and text.endswith("/"):
                anchor_end = True
                text = text[:-1]
            add_token(text, case_sensitive, anchor_start, anchor_end)
            continue

        end_idx = i
        while end_idx < n:
            if raw[end_idx] == '"':
                break
            if raw[end_idx] == "/" and end_idx > i and raw[end_idx - 1].isspace():
                break
            end_idx += 1
        chunk = raw[i:end_idx].strip()
        i = end_idx

        if chunk:
            if chunk.endswith("/"):
                add_token(chunk[:-1], False, False, True)
            elif tokens or i < n:
                for word in chunk.split():
                    if word.endswith("/"):
                        add_token(word[:-1], False, False, True)
                    else:
                        add_token(word, False, False, False)
            else:
                add_token(chunk, False, False, False)

    return tokens


def matches_search_token(raw_fields: list[str], token: SearchToken) -> bool:
    for raw_field in raw_fields:
        if not raw_field:
            continue
        val = raw_field if token.case_sensitive else strip_accents_lower(raw_field)
        if token.anchor_start and token.anchor_end:
            if val == token.text:
                return True
        elif token.anchor_start:
            if val.startswith(token.text):
                return True
        elif token.anchor_end:
            if val.endswith(token.text):
                return True
        else:
            if token.text in val:
                return True
    return False


def matches_all_search_tokens(raw_fields: list[str], tokens: list[SearchToken]) -> bool:
    if not tokens:
        return True
    return all(matches_search_token(raw_fields, tok) for tok in tokens)