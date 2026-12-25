/**
 * @file Justfile grammar for tree-sitter
 * @author Anshuman Medhi <amedhi@connect.ust.uk>
 * @author Trevor Gross <tmgross@umich.edu>
 * @author Amaan Qureshi <amaanq12@gmail.com>
 * @license Apache-2.0
 */

/// <reference types="tree-sitter-cli/dsl" />
// @ts-check

const ESCAPE_SEQUENCE = token(/\\([nrt"\\]|u\{[0-9a-fA-F]{1,6}\}|(\r?\n))/);
// Flags to `/usr/bin/env`, anything that starts with a dash
const SHEBANG_ENV_FLAG = token(/-\S*/);

/**
 * Creates a rule to match one or more of the rules separated by a comma
 *
 * @param {RuleOrLiteral} rule
 *
 * @return {SeqRule}
 */
function comma_sep1(rule) {
  return seq(rule, repeat(seq(",", rule)));
}

/**
 * Creates a rule to match an array-like structure filled with `item`
 *
 * @param {RuleOrLiteral} rule
 *
 * @return {Rule}
 */
function array(rule) {
  const item = field("element", rule);
  return field("array", seq("[", optional(field("content", seq(comma_sep1(item), optional(item)))), "]"));
}

export default grammar({
  name: "just",

  externals: ($) => [$._indent, $._dedent, $._newline, $.text, $.error_recovery],

  // Allow comments, backslash-escaped newlines (with optional trailing whitespace),
  // and whitespace anywhere
  extras: ($) => [$.comment, /\\(\n|\r\n)\s*/, /\s/],

  inline: ($) => [$._string, $._string_indented, $._raw_string_indented, $._expression_recurse],
  word: ($) => $.identifier,

  rules: {
    // justfile      : item* EOF
    source_file: ($) => seq(optional(seq($.shebang, $._newline)), repeat($._item)),

    // item          : recipe
    //               | alias
    //               | assignment
    //               | export
    //               | import
    //               | module
    //               | setting
    _item: ($) =>
      choice(
        $.recipe,
        $.alias,
        $.assignment,
        $.export,
        $.unexport,
        $.function_definition,
        $.import,
        $.module,
        $.setting,
      ),

    // alias         : 'alias' NAME ':=' NAME
    alias: ($) =>
      seq(
        repeat($.attribute),
        "alias",
        field("left", $.identifier),
        ":=",
        repeat($._module_path),
        field("right", $.identifier),
      ),
    // assignment    : NAME ':=' expression _eol
    assignment: ($) =>
      seq(
        repeat($.attribute),
        optional("eager"),
        field(
          "left",
          choice(
            $.identifier,
            alias("assert", $.identifier),
            alias("eager", $.identifier),
            alias("unexport", $.identifier),
          ),
        ),
        ":=",
        field("right", $.expression),
        $._newline,
      ),

    // export        : 'export' assignment
    export: ($) => seq(repeat($.attribute), "export", $.assignment),

    // unexport      : 'unexport' NAME eol
    unexport: ($) => seq(repeat($.attribute), "unexport", field("name", $.identifier), $._newline),

    // function      : NAME '(' (NAME (',' NAME)* ','?)? ')' ':=' expression eol
    function_definition: ($) =>
      seq(
        field("name", choice($.identifier, alias("unexport", $.identifier))),
        "(",
        optional(
          seq(field("parameter", $.identifier), repeat(seq(",", field("parameter", $.identifier))), optional(",")),
        ),
        ")",
        ":=",
        field("body", $.expression),
        $._newline,
      ),

    // import        : 'import' '?'? 'glob'? string
    import: ($) => seq(repeat($.attribute), "import", optional("?"), optional("glob"), $.string),

    // module        : 'mod' '?'? string?
    module: ($) =>
      seq(repeat($.attribute), "mod", optional("?"), field("name", $.identifier), optional($.string), $._newline),

    // setting       : 'set' 'dotenv-load' boolean?
    //               | 'set' 'export' boolean?
    //               | 'set' 'positional-arguments' boolean?
    //               | 'set' 'shell' ':=' '[' string (',' string)* ','? ']'
    setting: ($) => seq(repeat($.attribute), $._setting),

    _setting: ($) =>
      choice(
        seq(
          "set",
          field("left", $.identifier),
          field("right", optional(seq(":=", choice($.boolean, $.string, array($.string))))),
          $._newline,
        ),
        seq("set", "shell", ":=", field("right", array($.string)), $._newline),
      ),

    // boolean       : ':=' ('true' | 'false')
    boolean: (_) => choice("true", "false"),

    // expression    : 'if' condition '{' expression '}' 'else' '{' expression '}'
    //               | value '/' expression
    //               | value '+' expression
    //               | value
    expression: ($) => seq(optional("/"), $._expression_inner),

    _expression_inner: ($) =>
      choice(
        $.if_expression,
        prec.left(-2, seq($._expression_recurse, "||", $._expression_recurse)),
        prec.left(-1, seq($._expression_recurse, "&&", $._expression_recurse)),
        prec.left(2, seq($._expression_recurse, "+", $._expression_recurse)),
        prec.left(1, seq($._expression_recurse, "/", $._expression_recurse)),
        prec.left(2, seq($._expression_recurse, "++", $._expression_recurse)),
        $.value,
      ),

    // We can't mark `_expression_inner` inline because it causes an infinite
    // loop at generation, so we just alias it.
    _expression_recurse: ($) => alias($._expression_inner, "expression"),

    if_expression: ($) =>
      seq(
        "if",
        $.condition,
        field("consequence", $._braced_expr),
        repeat(field("alternative", $.else_if_clause)),
        optional(field("alternative", $.else_clause)),
      ),

    else_if_clause: ($) => seq("else", "if", $.condition, $._braced_expr),

    else_clause: ($) => seq("else", $._braced_expr),

    _braced_expr: ($) => seq("{", field("body", $.expression), "}"),

    // condition     : expression '==' expression
    //               | expression '!=' expression
    //               | expression '=~' expression
    condition: ($) =>
      choice(
        $._comparison,
        // verify whether this is valid
        $.expression,
      ),

    _comparison: ($) =>
      choice(
        seq($.expression, "==", $.expression),
        seq($.expression, "!=", $.expression),
        seq($.expression, choice("=~", "!~"), choice($.regex_literal, $.expression)),
      ),

    // Capture this special for injections
    regex_literal: ($) => prec(1, $.string),

    // value         : NAME '(' sequence? ')'
    //               | BACKTICK
    //               | INDENTED_BACKTICK
    //               | NAME
    //               | string
    //               | '(' expression ')'
    value: ($) =>
      prec.left(
        choice(
          $.function_call,
          alias($._assert_call, $.function_call),
          $.external_command,
          $.identifier,
          // `assert` is a function name, but not a reserved word
          alias("assert", $.identifier),
          $.string,
          $.numeric_error,
          seq("(", $.expression, ")"),
          $.list,
        ),
      ),

    // list          : '[' (expression (',' expression)* ','?)? ']'
    list: ($) => seq("[", optional(seq(comma_sep1($.expression), optional(","))), "]"),

    function_call: ($) => seq(field("name", $.identifier), "(", optional(field("arguments", $.sequence)), ")"),

    // `assert` takes a condition, which no other function does.
    _assert_call: ($) =>
      seq(
        field("name", alias("assert", $.identifier)),
        "(",
        field("arguments", alias($._comparison, $.condition)),
        ",",
        field("arguments", $.expression),
        optional(","),
        ")",
      ),

    external_command: ($) => choice(seq($._backticked), seq($._indented_backticked)),

    // sequence      : expression ',' sequence
    //               | expression ','?
    sequence: ($) => comma_sep1($.expression),

    // Key=value argument for attributes like [arg("x", pattern='\d+')]
    attribute_kv_argument: ($) => seq(field("key", $.identifier), "=", field("value", $.expression)),

    attribute: ($) =>
      seq(
        "[",
        comma_sep1(
          choice(
            $.identifier,
            seq(
              $.identifier,
              "(",
              optional(field("argument", comma_sep1(choice($.attribute_kv_argument, $.expression)))),
              ")",
            ),
            seq($.identifier, ":", field("argument", $.expression)),
          ),
        ),
        "]",
        $._newline,
      ),

    // A complete recipe
    // recipe        : attribute? '@'? NAME parameter* variadic_parameters? ':' dependency* body?
    recipe: ($) => seq(repeat($.attribute), $.recipe_header, $._newline, optional($.recipe_body)),

    recipe_header: ($) =>
      seq(
        optional("@"),
        field(
          "name",
          choice(
            $.identifier,
            alias("alias", $.identifier),
            alias("assert", $.identifier),
            alias("eager", $.identifier),
            alias("export", $.identifier),
            alias("import", $.identifier),
            alias("mod", $.identifier),
            alias("set", $.identifier),
            alias("unexport", $.identifier),
          ),
        ),
        optional($.parameters),
        ":",
        optional($.dependencies),
      ),

    parameters: ($) => seq(repeat($.parameter), choice($.parameter, $.variadic_parameter)),

    // FIXME: do we really have leading `$`s here?`
    // parameter     : '$'? NAME
    //               | '$'? NAME '=' value
    parameter: ($) => seq(optional("$"), field("name", $.identifier), optional(seq("=", field("default", $.value)))),

    // variadic_parameters      : '*' parameter
    //               | '+' parameter
    variadic_parameter: ($) => seq(field("kleene", choice("*", "+")), $.parameter),

    dependencies: ($) => repeat1(seq(optional("&&"), $.dependency)),

    // dependency    : NAME
    //               | '*'? '(' NAME argument* ')'
    dependency: ($) =>
      choice(seq(repeat($._module_path), field("name", $.identifier)), seq(optional("*"), $.dependency_expression)),

    // `module::` before a recipe name
    _module_path: ($) => seq(field("module", $.identifier), "::"),

    // contents of `(recipe expression)`
    dependency_expression: ($) =>
      seq("(", repeat($._module_path), field("name", $.identifier), repeat(seq(optional("*"), $.expression)), ")"),

    // body          : INDENT line+ DEDENT
    recipe_body: ($) =>
      seq(
        $._indent,
        optional(seq(field("shebang", $.shebang), $._newline)),
        repeat(choice(seq($.recipe_line, $._newline), $._newline)),
        $._dedent,
      ),

    recipe_line: ($) => seq(optional($.recipe_line_prefix), repeat1(choice($.text, $.interpolation))),

    recipe_line_prefix: (_) =>
      choice(
        ...["@", "-", "?"].flatMap((a) => [
          a,
          ...["@", "-", "?"]
            .filter((b) => b !== a)
            .flatMap((b) => [a + b, ...["@", "-", "?"].filter((c) => c !== a && c !== b).map((c) => a + b + c)]),
        ]),
      ),

    // Any shebang. Needs a named field to apply injection queries correctly.
    shebang: ($) => seq(/#![ \t]*/, choice($._shebang_with_lang, $._opaque_shebang)),

    // Shebang with a nested `language` token that we can extract
    _shebang_with_lang: ($) =>
      seq(/\S*\//, optional(seq("env", repeat(SHEBANG_ENV_FLAG))), alias($.identifier, $.language), /.*/),

    // Fallback shebang, any string
    _opaque_shebang: (_) => /[^/\n]+/,

    // string        : STRING
    //               | INDENTED_STRING
    //               | RAW_STRING
    //               | INDENTED_RAW_STRING
    string: ($) =>
      choice(
        $._string_indented,
        $._raw_string_indented,
        $._string,
        // _raw_string, can't be written as a separate inline for osm reason
        /[xf]?'[^']*'/,
      ),

    _raw_string_indented: (_) => seq(/[xf]?'''/, repeat(/./), "'''"),
    _string: ($) => seq(/[xf]?"/, repeat(choice($.escape_sequence, /[^\\"]+/)), '"'),
    // We need try two separate munches so neither escape sequences nor
    // potential closing quotes get eaten.
    // One or two quotes are content; the closing `"""` outranks them
    _string_indented: ($) =>
      seq(/[xf]?"""/, repeat(choice($.escape_sequence, /[^\\"]+/, token(prec(-1, /""?/)))), '"""'),

    escape_sequence: (_) => ESCAPE_SEQUENCE,

    _backticked: ($) => seq("`", optional(alias($._command_text, $.command_body)), "`"),
    _indented_backticked: ($) => seq("```", optional(alias($._indented_command_text, $.command_body)), "```"),

    // The precedence keeps a `#` inside the backticks from being read as a comment.
    _command_text: (_) => token.immediate(prec(1, /[^`]+/)),
    _indented_command_text: (_) => token.immediate(prec(1, /([^`]|`[^`]|``[^`])+/)),

    // interpolation : '{{' expression '}}'
    interpolation: ($) => seq("{{", $.expression, "}}"),

    identifier: (_) => /[a-zA-Z_][a-zA-Z0-9_-]*/,

    // Numbers aren't allowed as values, but we capture them anyway as errors so
    // they don't mess up the whole syntax
    numeric_error: (_) => /(\d+\.\d*|\d+)/,

    // `# ...` comment
    comment: (_) => token(prec(-1, /#.*/)),
  },
});
