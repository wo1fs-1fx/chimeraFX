// ChimeraFX native — a small JSON reader (render plans from the JS engine, look files).
#pragma once

#include <string>
#include <utility>
#include <vector>

namespace cfx {

class Json {
 public:
  enum Type { Null, Bool, Number, String, Array, Object };

  Json() = default;
  /** Parses `text`; on a syntax error returns null and sets *error (when given). */
  static Json parse(const std::string& text, std::string* error = nullptr);

  Type type() const { return type_; }
  bool isNull() const { return type_ == Null; }
  bool isNumber() const { return type_ == Number; }
  bool isString() const { return type_ == String; }
  bool isArray() const { return type_ == Array; }
  bool isObject() const { return type_ == Object; }

  /** The number, or `fallback` for anything else (like U.finite: NaN never comes from JSON). */
  double num(double fallback = 0) const { return type_ == Number ? n_ : fallback; }
  bool boolean(bool fallback = false) const { return type_ == Bool ? b_ : fallback; }
  /** The string, or `fallback` for anything else. */
  std::string str(const std::string& fallback = std::string()) const { return type_ == String ? s_ : fallback; }

  size_t size() const { return type_ == Array ? a_.size() : (type_ == Object ? o_.size() : 0); }
  /** Array element (a null value when out of range or not an array). */
  const Json& operator[](size_t i) const;
  /** Object member (a null value when missing or not an object). */
  const Json& operator[](const std::string& key) const;
  const Json& operator[](const char* key) const { return (*this)[std::string(key)]; }
  bool has(const std::string& key) const;
  const std::vector<Json>& items() const { return a_; }
  const std::vector<std::pair<std::string, Json>>& members() const { return o_; }

 private:
  friend class JsonParser;
  Type type_ = Null;
  bool b_ = false;
  double n_ = 0;
  std::string s_;
  std::vector<Json> a_;
  std::vector<std::pair<std::string, Json>> o_;
};

/** JSON string literal for `s` (quotes and escapes), for writing small reports. */
std::string jsonQuote(const std::string& s);

}  // namespace cfx
