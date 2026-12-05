// ChimeraFX native — a small JSON reader.
#include "cfx_json.h"

#include <cstdio>
#include <cstdlib>
#include <xlocale.h>

namespace cfx {

namespace {
const Json& nullJson() {
  static const Json n;
  return n;
}
// Numbers are parsed in the C locale whatever the host set (a host locale with a decimal
// comma would otherwise read "0.5" as 0).
locale_t cLocale() {
  static locale_t loc = newlocale(LC_ALL_MASK, "C", nullptr);
  return loc;
}
}  // namespace

class JsonParser {
 public:
  JsonParser(const std::string& t) : t_(t) {}

  bool parseDocument(Json& out, std::string& err) {
    ws();
    if (!value(out, 0)) { err = err_.empty() ? "invalid JSON" : err_; return false; }
    ws();
    if (p_ != t_.size()) { err = at("unexpected text after the value"); return false; }
    return true;
  }

 private:
  const std::string& t_;
  size_t p_ = 0;
  std::string err_;

  std::string at(const char* what) { return std::string(what) + " at offset " + std::to_string(p_); }
  bool fail(const char* what) { if (err_.empty()) err_ = at(what); return false; }
  void ws() { while (p_ < t_.size() && (t_[p_] == ' ' || t_[p_] == '\t' || t_[p_] == '\n' || t_[p_] == '\r')) p_++; }
  bool lit(const char* s) {
    size_t n = std::char_traits<char>::length(s);
    if (t_.compare(p_, n, s) != 0) return false;
    p_ += n;
    return true;
  }

  bool value(Json& v, int depth) {
    if (depth > 200) return fail("JSON nested too deeply");
    if (p_ >= t_.size()) return fail("unexpected end of JSON");
    char c = t_[p_];
    if (c == '{') return object(v, depth);
    if (c == '[') return array(v, depth);
    if (c == '"') { v.type_ = Json::String; return string(v.s_); }
    if (c == 't') { if (!lit("true")) return fail("invalid literal"); v.type_ = Json::Bool; v.b_ = true; return true; }
    if (c == 'f') { if (!lit("false")) return fail("invalid literal"); v.type_ = Json::Bool; v.b_ = false; return true; }
    if (c == 'n') { if (!lit("null")) return fail("invalid literal"); v.type_ = Json::Null; return true; }
    if (c == '-' || (c >= '0' && c <= '9')) return number(v);
    return fail("unexpected character");
  }

  bool number(Json& v) {
    const char* s = t_.c_str() + p_;
    char* end = nullptr;
    double d = strtod_l(s, &end, cLocale());
    if (end == s) return fail("invalid number");
    p_ += size_t(end - s);
    v.type_ = Json::Number;
    v.n_ = d;
    return true;
  }

  static void utf8(std::string& out, unsigned cp) {
    if (cp < 0x80) out += char(cp);
    else if (cp < 0x800) { out += char(0xC0 | (cp >> 6)); out += char(0x80 | (cp & 0x3F)); }
    else if (cp < 0x10000) { out += char(0xE0 | (cp >> 12)); out += char(0x80 | ((cp >> 6) & 0x3F)); out += char(0x80 | (cp & 0x3F)); }
    else { out += char(0xF0 | (cp >> 18)); out += char(0x80 | ((cp >> 12) & 0x3F)); out += char(0x80 | ((cp >> 6) & 0x3F)); out += char(0x80 | (cp & 0x3F)); }
  }
  bool hex4(unsigned& cp) {
    if (p_ + 4 > t_.size()) return fail("truncated \\u escape");
    cp = 0;
    for (int i = 0; i < 4; i++) {
      char c = t_[p_++];
      cp <<= 4;
      if (c >= '0' && c <= '9') cp |= unsigned(c - '0');
      else if (c >= 'a' && c <= 'f') cp |= unsigned(c - 'a' + 10);
      else if (c >= 'A' && c <= 'F') cp |= unsigned(c - 'A' + 10);
      else return fail("invalid \\u escape");
    }
    return true;
  }
  bool string(std::string& out) {
    p_++;  // opening quote
    out.clear();
    while (p_ < t_.size()) {
      char c = t_[p_++];
      if (c == '"') return true;
      if (c != '\\') { out += c; continue; }
      if (p_ >= t_.size()) break;
      char e = t_[p_++];
      switch (e) {
        case '"': out += '"'; break;
        case '\\': out += '\\'; break;
        case '/': out += '/'; break;
        case 'b': out += '\b'; break;
        case 'f': out += '\f'; break;
        case 'n': out += '\n'; break;
        case 'r': out += '\r'; break;
        case 't': out += '\t'; break;
        case 'u': {
          unsigned cp;
          if (!hex4(cp)) return false;
          if (cp >= 0xD800 && cp <= 0xDBFF && p_ + 6 <= t_.size() && t_[p_] == '\\' && t_[p_ + 1] == 'u') {
            size_t save = p_;
            p_ += 2;
            unsigned lo;
            if (hex4(lo) && lo >= 0xDC00 && lo <= 0xDFFF) cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
            else { p_ = save; err_.clear(); }
          }
          utf8(out, cp);
          break;
        }
        default: return fail("invalid escape");
      }
    }
    return fail("unterminated string");
  }
  bool array(Json& v, int depth) {
    p_++;
    v.type_ = Json::Array;
    ws();
    if (p_ < t_.size() && t_[p_] == ']') { p_++; return true; }
    for (;;) {
      Json item;
      ws();
      if (!value(item, depth + 1)) return false;
      v.a_.push_back(std::move(item));
      ws();
      if (p_ < t_.size() && t_[p_] == ',') { p_++; continue; }
      if (p_ < t_.size() && t_[p_] == ']') { p_++; return true; }
      return fail("expected , or ]");
    }
  }
  bool object(Json& v, int depth) {
    p_++;
    v.type_ = Json::Object;
    ws();
    if (p_ < t_.size() && t_[p_] == '}') { p_++; return true; }
    for (;;) {
      ws();
      if (p_ >= t_.size() || t_[p_] != '"') return fail("expected a key");
      std::string key;
      if (!string(key)) return false;
      ws();
      if (p_ >= t_.size() || t_[p_] != ':') return fail("expected :");
      p_++;
      ws();
      Json val;
      if (!value(val, depth + 1)) return false;
      v.o_.emplace_back(std::move(key), std::move(val));
      ws();
      if (p_ < t_.size() && t_[p_] == ',') { p_++; continue; }
      if (p_ < t_.size() && t_[p_] == '}') { p_++; return true; }
      return fail("expected , or }");
    }
  }
};

Json Json::parse(const std::string& text, std::string* error) {
  Json out;
  std::string err;
  JsonParser p(text);
  if (!p.parseDocument(out, err)) {
    if (error) *error = err;
    return Json();
  }
  if (error) error->clear();
  return out;
}

const Json& Json::operator[](size_t i) const {
  if (type_ != Array || i >= a_.size()) return nullJson();
  return a_[i];
}

const Json& Json::operator[](const std::string& key) const {
  if (type_ != Object) return nullJson();
  // Last one wins, like JSON.parse.
  for (size_t i = o_.size(); i-- > 0;) if (o_[i].first == key) return o_[i].second;
  return nullJson();
}

bool Json::has(const std::string& key) const {
  if (type_ != Object) return false;
  for (const auto& m : o_) if (m.first == key) return true;
  return false;
}

std::string jsonQuote(const std::string& s) {
  std::string out = "\"";
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          snprintf(buf, sizeof buf, "\\u%04x", c);
          out += buf;
        } else out += char(c);
    }
  }
  out += '"';
  return out;
}

}  // namespace cfx
