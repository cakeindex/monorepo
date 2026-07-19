/**
 * JSON.parse accepts duplicate object keys and silently keeps the last value.
 * Security evidence should have one unambiguous interpretation, so scan the
 * JSON grammar first and reject duplicates before handing it to JSON.parse.
 */
export function parseStrictJson(text: string): unknown {
  const scanner = new JsonScanner(text);
  scanner.scan();
  return JSON.parse(text) as unknown;
}

class JsonScanner {
  private index = 0;

  constructor(private readonly input: string) {}

  scan(): void {
    this.skipWhitespace();
    this.scanValue("$");
    this.skipWhitespace();
    if (this.index !== this.input.length) {
      this.fail("unexpected trailing input");
    }
  }

  private scanValue(path: string): void {
    this.skipWhitespace();
    const character = this.input[this.index];
    if (character === "{") {
      this.scanObject(path);
      return;
    }
    if (character === "[") {
      this.scanArray(path);
      return;
    }
    if (character === '"') {
      this.scanString();
      return;
    }
    if (character === "t") {
      this.scanLiteral("true");
      return;
    }
    if (character === "f") {
      this.scanLiteral("false");
      return;
    }
    if (character === "n") {
      this.scanLiteral("null");
      return;
    }
    this.scanNumber();
  }

  private scanObject(path: string): void {
    this.index += 1;
    this.skipWhitespace();
    if (this.input[this.index] === "}") {
      this.index += 1;
      return;
    }

    const keys = new Set<string>();
    while (true) {
      this.skipWhitespace();
      if (this.input[this.index] !== '"') {
        this.fail("expected an object key");
      }
      const key = this.scanString();
      if (keys.has(key)) {
        throw new SyntaxError(`duplicate JSON key at ${path}.${key}`);
      }
      keys.add(key);
      this.skipWhitespace();
      this.expect(":");
      this.scanValue(`${path}.${key}`);
      this.skipWhitespace();
      const separator = this.input[this.index];
      if (separator === "}") {
        this.index += 1;
        return;
      }
      this.expect(",");
    }
  }

  private scanArray(path: string): void {
    this.index += 1;
    this.skipWhitespace();
    if (this.input[this.index] === "]") {
      this.index += 1;
      return;
    }

    let item = 0;
    while (true) {
      this.scanValue(`${path}[${item}]`);
      item += 1;
      this.skipWhitespace();
      const separator = this.input[this.index];
      if (separator === "]") {
        this.index += 1;
        return;
      }
      this.expect(",");
    }
  }

  private scanString(): string {
    const start = this.index;
    this.index += 1;
    while (this.index < this.input.length) {
      const character = this.input[this.index];
      if (character === '"') {
        this.index += 1;
        return JSON.parse(this.input.slice(start, this.index)) as string;
      }
      if (character === "\\") {
        this.index += 1;
        const escape = this.input[this.index];
        if (escape === "u") {
          const digits = this.input.slice(this.index + 1, this.index + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(digits)) {
            this.fail("invalid unicode escape");
          }
          this.index += 5;
          continue;
        }
        if (!['"', "\\", "/", "b", "f", "n", "r", "t"].includes(escape ?? "")) {
          this.fail("invalid string escape");
        }
        this.index += 1;
        continue;
      }
      if (character === undefined || character.charCodeAt(0) <= 0x1f) {
        this.fail("invalid character in string");
      }
      this.index += 1;
    }
    this.fail("unterminated string");
  }

  private scanNumber(): void {
    const match = this.input
      .slice(this.index)
      .match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (match === null) {
      this.fail("expected a JSON value");
    }
    this.index += match[0].length;
  }

  private scanLiteral(literal: string): void {
    if (this.input.slice(this.index, this.index + literal.length) !== literal) {
      this.fail(`expected ${literal}`);
    }
    this.index += literal.length;
  }

  private expect(character: string): void {
    if (this.input[this.index] !== character) {
      this.fail(`expected ${character}`);
    }
    this.index += 1;
  }

  private skipWhitespace(): void {
    while (/\s/.test(this.input[this.index] ?? "") && this.index < this.input.length) {
      this.index += 1;
    }
  }

  private fail(message: string): never {
    throw new SyntaxError(`${message} at byte ${this.index}`);
  }
}
