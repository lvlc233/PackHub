/* Packhub Studio v3 · 纯逻辑层
   合约：docs/redesign-spec-v3.md 第 5 节。classic script，不查询 DOM、不读别的模块；
   需要的数据一律由参数传入（pack、labels、host），自己只挂在 window.PH_LIB 上。

   这一层回答三件事，都用可复算的字符串：
   - 它会怎么做：showOf 从 SKILL.md 的正文长出走位，不靠手写对话；
   - 它装得成吗：checksOf 的八项检查，失败路径必须可达；
   - 交出去的是什么：packhub.yaml + 资源文件 + verify.json 打成的 zip。

   哈希口径：canonical* 函数自己拼规范化 JSON（键序固定、集合排序），所以同一份内容
   换个资源顺序也算出同一个哈希；`sha256-` + base64 与真实 verify.json 同形。 */

(function (global) {
  'use strict';

  /* ================================================================ 基础 */

  var TOKEN_RE = /^(tool|skill|content|config)\/([a-z][a-z0-9-]*)@([1-9][0-9]*)$/;
  var TOKEN_SCAN_RE = /\b(tool|skill|content|config)\/[a-z][a-z0-9-]*@[1-9][0-9]*/g;
  var FORM_LABELS = { tool: '工具', skill: '技能', content: '内容', config: '配置' };
  var TYPE_LABELS = {
    skill: '技能',
    mcp: '工具服务',
    knowledge: '参考资料',
    prompt: '提示词',
    config: '配置',
    tool2: '命令行工具'
  };
  var SLUG_RE = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;
  var SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
  var TITLE_MAX = 80;
  var DESCRIPTION_MAX = 600;

  function str(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function list(value) {
    return Array.isArray(value) ? value : [];
  }

  function resourcesOf(pack) {
    return list(pack && pack.resources);
  }

  function hostsOf(pack) {
    return list(pack && pack.hosts).filter(function (host) {
      return typeof host === 'string' && host.length > 0;
    });
  }

  function unique(values) {
    var out = [];
    var seen = {};
    values.forEach(function (value) {
      var key = String(value);
      if (seen[key]) return;
      seen[key] = true;
      out.push(key);
    });
    return out;
  }

  function sortedStrings(values) {
    return unique(list(values).map(String)).sort();
  }

  /** 包内路径统一成 posix 相对路径：zip 与 packhub.yaml 的 source 都按这个写。 */
  function posixPath(value) {
    return String(value == null ? '' : value)
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .replace(/^\/+/, '');
  }

  function basename(value) {
    var parts = posixPath(value).split('/');
    return parts[parts.length - 1] || '';
  }

  function labelOf(resource) {
    return str(resource && resource.label) || str(resource && resource.name) || str(resource && resource.id);
  }

  function typeLabel(resource) {
    return TYPE_LABELS[resource && resource.type] || String((resource && resource.type) || '资源');
  }

  /**
   * 资源的有效文件：修订（revisions[path].after）盖上原文。
   * 上游原文不进任何产物——这是这个产品唯一有灵魂的决定，产物里只有「你的版本」。
   */
  function filesOf(resource) {
    var revisions = (resource && resource.revisions) || {};
    return list(resource && resource.files).map(function (file) {
      var path = posixPath(file && file.path);
      var revision = revisions[path];
      var content =
        revision && typeof revision.after === 'string'
          ? revision.after
          : String(file && file.content != null ? file.content : '');
      return { path: path, content: content };
    });
  }

  /** 资源文件在包内的相对位置：去掉作者那边带的前缀 `<id>/`（库里按 id 分目录存）。 */
  function packRelative(resource, path) {
    var rel = posixPath(path);
    var id = str(resource && resource.id);
    if (id && rel.indexOf(id + '/') === 0) rel = rel.slice(id.length + 1);
    return rel || basename(path);
  }

  /**
   * 技能正文只认 SKILL.md（大小写不敏感）。没有就不能假装有走位——检查里会 fail，
   * 走位这里给空，让作者看见「它还没有主角的说明」。
   */
  function skillFileOf(resource) {
    return (
      filesOf(resource).filter(function (file) {
        return /(^|\/)skill\.md$/i.test(file.path);
      })[0] || null
    );
  }

  /** 单文件资源（知识 / 提示词 / 配置）的主文件：优先 .md，否则第一个。 */
  function primaryFileOf(resource) {
    var files = filesOf(resource);
    var md = files.filter(function (file) {
      return /\.md$/i.test(file.path);
    })[0];
    return md || files[0] || { path: '', content: '' };
  }

  function providersOf(pack) {
    var index = {};
    resourcesOf(pack).forEach(function (resource) {
      list(resource.provides).forEach(function (token) {
        if (!index[token]) index[token] = resource;
      });
    });
    return index;
  }

  function tokenInfo(token, labels) {
    var text = String(token == null ? '' : token);
    var match = TOKEN_RE.exec(text);
    var form = match ? match[1] : '';
    var name = match ? match[2] : text;
    var map = labels || fallbackLabels();
    return {
      token: text,
      form: form,
      name: name,
      label: str(map[text]) || name,
      formLabel: form ? FORM_LABELS[form] : ''
    };
  }

  /** 令牌的中文兜底名放在 data.js 的 labels 里；调用方传了 labels 就用传进来的。 */
  function fallbackLabels() {
    var data = global.PH_DATA;
    return data && data.labels ? data.labels : {};
  }

  /** 正文里出现的令牌，按出现顺序去重。 */
  function scanTokens(text) {
    var source = String(text == null ? '' : text);
    var out = [];
    var seen = {};
    var match;
    TOKEN_SCAN_RE.lastIndex = 0;
    while ((match = TOKEN_SCAN_RE.exec(source)) !== null) {
      var token = match[0];
      if (seen[token]) continue;
      seen[token] = true;
      out.push(token);
    }
    return out;
  }

  /* ================================================================ SHA-256 */

  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function rotr(value, bits) {
    return (value >>> bits) | (value << (32 - bits));
  }

  /** 字符串 → UTF-8 字节。自己写：file:// 下与 node:vm 里都不保证有 TextEncoder。 */
  function utf8Bytes(text) {
    var source = String(text == null ? '' : text);
    var out = [];
    for (var i = 0; i < source.length; i++) {
      var code = source.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < source.length) {
        var next = source.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
          i += 1;
        }
      }
      if (code < 0x80) out.push(code);
      else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    return new Uint8Array(out);
  }

  function base64Of(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i];
      var b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
      var b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += B64.charAt(b0 >> 2);
      out += B64.charAt(((b0 & 3) << 4) | (b1 >> 4));
      out += i + 1 < bytes.length ? B64.charAt(((b1 & 15) << 2) | (b2 >> 6)) : '=';
      out += i + 2 < bytes.length ? B64.charAt(b2 & 63) : '=';
    }
    return out;
  }

  /** SHA-256（纯 JS，同步）。输入 UTF-8 字节的长度写在块尾 8 字节大端里。 */
  function sha256Digest(bytes) {
    var length = bytes.length;
    var blocks = (((length + 8) >> 6) + 1) << 6;
    var buffer = new Uint8Array(blocks);
    buffer.set(bytes);
    buffer[length] = 0x80;
    var view = new DataView(buffer.buffer);
    // 位长度 = length * 8，拆成高低 32 位写进去（length/2^29 是高位）
    view.setUint32(blocks - 8, Math.floor(length / 0x20000000));
    view.setUint32(blocks - 4, (length << 3) >>> 0);

    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var W = new Uint32Array(64);
    for (var offset = 0; offset < blocks; offset += 64) {
      for (var i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4);
      for (var j = 16; j < 64; j++) {
        var s0 = rotr(W[j - 15], 7) ^ rotr(W[j - 15], 18) ^ (W[j - 15] >>> 3);
        var s1 = rotr(W[j - 2], 17) ^ rotr(W[j - 2], 19) ^ (W[j - 2] >>> 10);
        W[j] = (W[j - 16] + s0 + W[j - 7] + s1) >>> 0;
      }
      var a = H[0];
      var b = H[1];
      var c = H[2];
      var d = H[3];
      var e = H[4];
      var f = H[5];
      var g = H[6];
      var h = H[7];
      for (var k = 0; k < 64; k++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K[k] + W[k]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0;
      H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0;
      H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0;
      H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0;
      H[7] = (H[7] + h) >>> 0;
    }

    var out = new Uint8Array(32);
    for (var n = 0; n < 8; n++) {
      out[n * 4] = H[n] >>> 24;
      out[n * 4 + 1] = (H[n] >>> 16) & 0xff;
      out[n * 4 + 2] = (H[n] >>> 8) & 0xff;
      out[n * 4 + 3] = H[n] & 0xff;
    }
    return out;
  }

  function sha256Base64(text) {
    return 'sha256-' + base64Of(sha256Digest(utf8Bytes(text)));
  }

  /* ================================================================ 走位 */

  /** 拆 front matter：`---` 包住的开头。没有就当整篇是正文。 */
  function splitFrontMatter(text) {
    var source = String(text == null ? '' : text).replace(/\r\n/g, '\n');
    var match = /^---\n([\s\S]*?)\n---\n?/.exec(source);
    if (!match) return { front: '', body: source };
    return { front: match[1], body: source.slice(match[0].length) };
  }

  /** front matter 的 `key: value`：只认一行一个键，够判断 name / description 在不在。 */
  function frontMatterFields(front) {
    var fields = {};
    String(front || '')
      .split('\n')
      .forEach(function (line) {
        var match = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
        if (!match) return;
        var value = match[2].trim().replace(/^["']|["']$/g, '');
        fields[match[1]] = value;
      });
    return fields;
  }

  function cleanStepTitle(title) {
    return String(title || '')
      .replace(/^\s*\d+\s*[.、)）]\s*/, '')
      .replace(/\s*#+\s*$/, '')
      .trim();
  }

  /**
   * 按 `## ` 切步骤。围栏代码块里的 `## ` 不算标题——技能文档里贴 Markdown 例子很常见，
   * 切错一步，整场走位就是假的。
   */
  function parseSkillBody(body) {
    var lines = String(body == null ? '' : body).replace(/\r\n/g, '\n').split('\n');
    var heads = [];
    var inFence = false;
    lines.forEach(function (line, index) {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        return;
      }
      if (inFence) return;
      var match = /^##\s+(.+?)\s*#*\s*$/.exec(line);
      if (match) heads.push({ line: index, title: cleanStepTitle(match[1]) });
    });
    if (heads.length === 0) {
      return { preamble: '', steps: [{ title: '按技能说明执行', text: lines.join('\n') }] };
    }
    var preamble = lines.slice(0, heads[0].line).join('\n');
    var steps = heads.map(function (head, index) {
      var end = index + 1 < heads.length ? heads[index + 1].line : lines.length;
      return { title: head.title, text: lines.slice(head.line + 1, end).join('\n') };
    });
    return { preamble: preamble, steps: steps };
  }

  function decorateToken(token, labels, providers) {
    var info = tokenInfo(token, labels);
    var provider = providers[info.token];
    info.provider = provider ? str(provider.name) || str(provider.id) : null;
    info.providerLabel = provider ? labelOf(provider) : null;
    info.missing = !provider;
    return info;
  }

  /**
   * gaps：一个令牌一行，人话名字打头。三种来源去重：
   * 走位步骤里没有提供者的令牌、preamble 里没有提供者的令牌、所有资源未满足的 needs。
   */
  function gapsOf(pack, labels, providers, stepTokens, preambleTokens) {
    var consumers = {};
    resourcesOf(pack).forEach(function (resource) {
      list(resource.needs).forEach(function (token) {
        if (!consumers[token]) consumers[token] = [];
        var name = str(resource.name) || str(resource.id);
        if (consumers[token].indexOf(name) < 0) consumers[token].push(name);
      });
    });

    var order = [];
    var add = function (token) {
      if (!providers[token] && order.indexOf(token) < 0) order.push(token);
    };
    list(preambleTokens).forEach(function (token) {
      add(token);
    });
    stepTokens.forEach(function (entry) {
      entry.tokens.forEach(function (token) {
        add(token);
      });
    });
    Object.keys(consumers).forEach(add);

    return order.map(function (token) {
      var info = tokenInfo(token, labels);
      var stepIndexes = [];
      stepTokens.forEach(function (entry) {
        if (entry.tokens.indexOf(token) >= 0 && stepIndexes.indexOf(entry.index) < 0) stepIndexes.push(entry.index);
      });
      return {
        token: token,
        name: info.name,
        label: info.label,
        consumers: consumers[token] || [],
        stepIndexes: stepIndexes
      };
    });
  }

  function showOf(pack, labels) {
    var resources = resourcesOf(pack);
    var providers = providersOf(pack);
    var skill = resources.filter(function (resource) {
      return resource.type === 'skill';
    })[0];
    var file = skill ? skillFileOf(skill) : null;

    if (!skill || !file) {
      return {
        hasSkill: Boolean(skill),
        preamble: [],
        steps: [],
        gaps: gapsOf(pack, labels, providers, [], [])
      };
    }

    var parsed = parseSkillBody(splitFrontMatter(file.content).body);
    var preambleTokens = scanTokens(parsed.preamble);
    var preamble = preambleTokens.map(function (token) {
      return decorateToken(token, labels, providers);
    });
    var stepTokens = parsed.steps.map(function (step, index) {
      return { index: index + 1, tokens: scanTokens(step.text) };
    });
    var steps = parsed.steps.map(function (step, index) {
      var tokens = stepTokens[index].tokens.map(function (token) {
        return decorateToken(token, labels, providers);
      });
      return {
        index: index + 1,
        title: step.title,
        tokens: tokens,
        missing: tokens.some(function (token) {
          return token.missing;
        })
      };
    });

    return {
      hasSkill: true,
      preamble: preamble,
      steps: steps,
      gaps: gapsOf(pack, labels, providers, stepTokens, preambleTokens)
    };
  }

  /* ================================================================ 落点 */

  /**
   * 资源在宿主上的落点。Studio 的落点是给人看的安装视图（与 packhub.yaml 里的
   * 包内 source 不是一回事）：技能与工具整目录，知识 / 提示词单文件，MCP 是登记项。
   */
  function targetOf(resource) {
    var id = str(resource && resource.id) || 'resource';
    switch (resource && resource.type) {
      case 'skill':
        return { op: 'link.skill', path: 'skills/' + id };
      case 'knowledge':
      case 'prompt':
        return { op: 'write', path: 'resources/' + id + '.md' };
      case 'config':
        return { op: 'write', path: 'config/' + id };
      case 'tool2':
        return { op: 'link.exec', path: 'tools/' + id };
      case 'mcp':
        return { op: 'register.mcp', path: 'mcpServers.' + id };
      default:
        return { op: 'write', path: 'resources/' + id + '.md' };
    }
  }

  function outcomesOf(pack, host) {
    return resourcesOf(pack).map(function (resource) {
      var target = targetOf(resource);
      var detail =
        resource.type === 'mcp'
          ? TYPE_LABELS.mcp + ' → ' + host + ' 的 ' + resource.id
          : typeLabel(resource) + ' → ' + target.path;
      return {
        resource: str(resource.name) || str(resource.id),
        op: target.op,
        detail: detail
      };
    });
  }

  /* ================================================================ 检查 */

  function check(id, label, status, detail) {
    return { id: id, type: id, label: label, status: status, detail: detail };
  }

  function manifestCheck(pack, resources) {
    var problems = [];
    var hosts = hostsOf(pack);
    if (!str(pack && pack.title)) problems.push('还缺标题');
    if (!str(pack && pack.promise)) problems.push('还缺承诺');
    if (!str(pack && pack.license)) problems.push('还缺许可证');
    if (!hosts.length) problems.push('还缺目标宿主');
    if (str(pack && pack.slug) && !SLUG_RE.test(str(pack.slug))) {
      problems.push('标识要写成 owner/name（小写字母、数字、连字符）：' + str(pack.slug));
    }
    if (str(pack && pack.version) && !SEMVER_RE.test(str(pack.version))) {
      problems.push('版本要写成 0.1.0 这种 semver：' + str(pack.version));
    }
    if (str(pack && pack.title).length > TITLE_MAX) {
      problems.push('标题超过 ' + TITLE_MAX + ' 个字，清单里放不下');
    }
    if (str(pack && pack.promise).length > DESCRIPTION_MAX) {
      problems.push('承诺超过 ' + DESCRIPTION_MAX + ' 个字，清单里放不下');
    }
    // 资源 id 直接当包内路径用（skills/<id>），写成别的形状清单就解析不了
    var badIds = resources.filter(function (resource) {
      return !/^[a-z][a-z0-9-]*$/.test(str(resource.id));
    });
    if (badIds.length) {
      problems.push(
        '资源标识只能用小写字母、数字、连字符，且字母开头：' +
          badIds
            .map(function (resource) {
              return str(resource.id) || '（空）';
            })
            .join('、')
      );
    }
    if (problems.length) return check('manifest', '清单', 'fail', problems.join('；'));
    return check(
      'manifest',
      '清单',
      'pass',
      '标题、承诺、标识、版本、许可证、宿主都齐（' + resources.length + ' 个资源）'
    );
  }

  function closureCheck(pack, providers, labels) {
    var needs = unique(
      resourcesOf(pack).reduce(function (all, resource) {
        return all.concat(list(resource.needs).map(String));
      }, [])
    );
    var missing = needs.filter(function (token) {
      return !providers[token];
    });
    if (missing.length) {
      return check(
        'closure',
        '能力',
        'fail',
        '还没有提供者：' +
          missing
            .map(function (token) {
              return tokenInfo(token, labels).label + '（' + token + '）';
            })
            .join('、')
      );
    }
    if (!needs.length) return check('closure', '能力', 'pass', '没有需要别人提供的能力');
    return check(
      'closure',
      '能力',
      'pass',
      needs.length + ' 项需要都接上了：' + needs.map(function (token) {
        return tokenInfo(token, labels).label;
      }).join('、')
    );
  }

  function frontMatterCheck(pack) {
    var skills = resourcesOf(pack).filter(function (resource) {
      return resource.type === 'skill';
    });
    if (!skills.length) return check('skill-frontmatter', '技能说明', 'pass', '还没有技能资源');
    var problems = [];
    skills.forEach(function (resource) {
      var file = skillFileOf(resource);
      if (!file) {
        problems.push(labelOf(resource) + '里没有 SKILL.md');
        return;
      }
      var fields = frontMatterFields(splitFrontMatter(file.content).front);
      var missing = [];
      if (!str(fields.name)) missing.push('name');
      if (!str(fields.description)) missing.push('description');
      if (missing.length) problems.push(labelOf(resource) + '的 SKILL.md 缺 ' + missing.join('、'));
    });
    if (problems.length) return check('skill-frontmatter', '技能说明', 'fail', problems.join('；'));
    return check(
      'skill-frontmatter',
      '技能说明',
      'pass',
      skills
        .map(function (resource) {
          return labelOf(resource) + '的 SKILL.md 有 name 和 description';
        })
        .join('；')
    );
  }

  function pinnedCheck(pack) {
    var resources = resourcesOf(pack);
    var unpinned = resources.filter(function (resource) {
      return !(resource.source && str(resource.source.pinned));
    });
    if (unpinned.length) {
      return check(
        'pinned',
        '钉版本',
        'fail',
        '本机资源没有固定版本：' +
          unpinned
            .map(labelOf)
            .join('、') +
          '。换成库里的来源，或钉一个版本再排'
      );
    }
    if (!resources.length) return check('pinned', '钉版本', 'pass', '还没有资源');
    return check('pinned', '钉版本', 'pass', resources.length + ' 个资源都钉在具体版本');
  }

  function referencesCheck(pack) {
    var skills = resourcesOf(pack).filter(function (resource) {
      return resource.type === 'skill';
    });
    if (!skills.length) return check('references', '引用', 'pass', '还没有技能资源');
    var undeclared = [];
    var declaredTokens = [];
    skills.forEach(function (resource) {
      var file = skillFileOf(resource);
      if (!file) return;
      var declared = unique(list(resource.provides).concat(list(resource.needs)).map(String));
      scanTokens(file.content).forEach(function (token) {
        if (declared.indexOf(token) >= 0) {
          if (declaredTokens.indexOf(token) < 0) declaredTokens.push(token);
          return;
        }
        undeclared.push(labelOf(resource) + ' 正文里的 ' + token);
      });
    });
    if (undeclared.length) {
      return check('references', '引用', 'warn', '正文里引用了没声明的令牌：' + undeclared.join('、'));
    }
    if (!declaredTokens.length) return check('references', '引用', 'pass', '技能正文没引用令牌');
    return check(
      'references',
      '引用',
      'pass',
      '正文引用的 ' + declaredTokens.length + ' 个令牌都声明过了：' + declaredTokens.join('、')
    );
  }

  function layoutCheck(pack, host) {
    var resources = resourcesOf(pack);
    var hosts = hostsOf(pack);
    var target = str(host) || hosts[0] || '';
    if (!target) return check('layout', '落点', 'fail', '还没有目标宿主，资源没有落点');
    if (!resources.length) return check('layout', '落点', 'pass', '还没有资源');
    return check(
      'layout',
      '落点',
      'pass',
      resources
        .map(function (resource) {
          return outcomesOf({ resources: [resource] }, target)[0].detail;
        })
        .join('；')
    );
  }

  /** run[0] 通常是解释器（node / python …），真正要检查的文件在第一个像路径的参数上。 */
  function scriptPathOf(run) {
    var args = list(run).map(String);
    if (!args.length) return '';
    if (args.length > 1 && /^(node|nodejs|python|python3|bash|sh|npx|pnpm|npm|deno|bun)$/i.test(args[0])) {
      return args[1];
    }
    return args[0];
  }

  /** 在包内找文件：先精确匹配，再按路径后缀，最后按文件名（作者写的路径常是资源内相对路径）。 */
  function findPackFile(pack, wanted) {
    var needle = posixPath(wanted);
    if (!needle) return null;
    var candidates = [];
    resourcesOf(pack).forEach(function (resource) {
      filesOf(resource).forEach(function (file) {
        candidates.push(file);
      });
    });
    var hit = candidates.filter(function (file) {
      return file.path === needle;
    })[0];
    if (hit) return hit;
    hit = candidates.filter(function (file) {
      return file.path.slice(-needle.length - 1) === '/' + needle;
    })[0];
    if (hit) return hit;
    var name = basename(needle);
    return (
      candidates.filter(function (file) {
        return basename(file.path) === name;
      })[0] || null
    );
  }

  function commandCheck(pack) {
    var verify = list(pack && pack.verify);
    var commands = verify.filter(function (entry) {
      return entry && entry.type === 'command' && list(entry.run).length;
    });
    if (!commands.length) {
      return check('command', '自检', 'warn', '还没有声明自检命令；这张表只能证明结构，不能证明它能跑');
    }
    var problems = [];
    commands.forEach(function (entry) {
      var wanted = scriptPathOf(entry.run);
      var file = findPackFile(pack, wanted);
      if (!file) {
        problems.push('自检脚本不在包里：' + (wanted || '（空的 run）'));
        return;
      }
      if (file.content.indexOf('#!') !== 0) {
        problems.push('自检脚本没有 shebang：' + file.path);
      }
    });
    if (problems.length) return check('command', '自检', 'fail', problems.join('；'));
    return check(
      'command',
      '自检',
      'pass',
      commands.length + ' 条自检脚本都在包里，都有 shebang（没在排练里真跑，退出码看排练记录）'
    );
  }

  function licenseCheck(pack) {
    var license = str(pack && pack.license);
    if (!license) return check('license', '许可证', 'fail', '还没有许可证');
    var unlicensed = resourcesOf(pack)
      .filter(function (resource) {
        return str(resource.license) === 'UNLICENSED';
      })
      .map(labelOf);
    if (license === 'UNLICENSED') return check('license', '许可证', 'warn', '许可证还是 UNLICENSED');
    if (unlicensed.length) {
      return check(
        'license',
        '许可证',
        'warn',
        license + ' · 还有 ' + unlicensed.length + ' 个资源标了 UNLICENSED：' + unlicensed.join('、')
      );
    }
    return check('license', '许可证', 'pass', license);
  }

  function checksOf(pack, host, labels) {
    var providers = providersOf(pack);
    var target = str(host) || hostsOf(pack)[0] || '';
    var checks = [
      manifestCheck(pack, resourcesOf(pack)),
      closureCheck(pack, providers, labels),
      frontMatterCheck(pack),
      pinnedCheck(pack),
      referencesCheck(pack),
      layoutCheck(pack, target),
      commandCheck(pack),
      licenseCheck(pack)
    ];
    return {
      ok: checks.every(function (item) {
        return item.status !== 'fail';
      }),
      checks: checks,
      outcomes: outcomesOf(pack, target || 'dsh')
    };
  }

  /* ================================================================ 哈希 */

  /** 资源的规范化内容：修订后的文件、排序过的能力声明；不含 instanceId / importedAt。 */
  function canonicalResource(resource) {
    return {
      id: str(resource.id),
      type: str(resource.type),
      name: str(resource.name),
      label: str(resource.label) || null,
      license: str(resource.license) || null,
      source: resource.source
        ? {
            kind: str(resource.source.kind) || null,
            ref: str(resource.source.ref) || null,
            pinned: str(resource.source.pinned) || null
          }
        : null,
      provides: sortedStrings(resource.provides),
      needs: sortedStrings(resource.needs),
      files: filesOf(resource)
        .map(function (file) {
          return { path: file.path, content: file.content };
        })
        .sort(function (a, b) {
          return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
        })
    };
  }

  function sortByJson(values) {
    return values.sort(function (a, b) {
      var left = JSON.stringify(a);
      var right = JSON.stringify(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }

  /**
   * 内容哈希：身份 + 安装内容。版本不进——交新版本不该让旧排练作废；
   * 改标题、承诺、许可证、资源文件或来源会让它变。
   */
  function contentHashOf(pack) {
    var payload = {
      slug: str(pack && pack.slug),
      title: str(pack && pack.title),
      promise: str(pack && pack.promise),
      license: str(pack && pack.license),
      hosts: sortedStrings(hostsOf(pack)),
      resources: sortByJson(resourcesOf(pack).map(canonicalResource))
    };
    return sha256Base64(JSON.stringify(payload));
  }

  /** 计划哈希：这次排练要为哪个宿主装哪些文件（章节顺序与字节都算进去）。 */
  function planHashOf(pack, host) {
    var resources = sortByJson(
      resourcesOf(pack).map(function (resource) {
        var target = targetOf(resource);
        return {
          id: str(resource.id),
          type: str(resource.type),
          op: target.op,
          to: target.path,
          files: filesOf(resource)
            .map(function (file) {
              return sha256Base64(file.content) + ' ' + file.path;
            })
            .sort()
        };
      })
    );
    return sha256Base64(
      JSON.stringify({
        host: str(host) || hostsOf(pack)[0] || '',
        resources: resources
      })
    );
  }

  /** 状态哈希：内容哈希 + 版本。用它判断「交了之后有没有动过」。 */
  function stateHashOf(pack) {
    return sha256Base64(
      JSON.stringify({
        content: contentHashOf(pack),
        version: str(pack && pack.version)
      })
    );
  }

  /* ================================================================ packhub.yaml */

  /** YAML 标量：能裸写就裸写，其余走 JSON 双引号（YAML 双引号与 JSON 转义兼容）。 */
  function yamlScalar(value) {
    var text = String(value == null ? '' : value);
    if (/^[A-Za-z0-9_][A-Za-z0-9_./@-]*$/.test(text) && !/^(true|false|null|yes|no|on|off|~)$/i.test(text)) {
      return text;
    }
    return JSON.stringify(text);
  }

  /** 通用块：只覆盖清单里用得到的形状（字符串、字符串数组、一层对象）。 */
  function yamlBlock(value, indent, lines) {
    var pad = new Array(indent + 1).join(' ');
    if (Array.isArray(value)) {
      if (!value.length) {
        lines.push(pad + '[]');
        return;
      }
      value.forEach(function (item) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          var sub = [];
          yamlBlock(item, indent + 2, sub);
          lines.push(pad + '- ' + sub[0].replace(/^\s+/, ''));
          for (var i = 1; i < sub.length; i++) lines.push(sub[i]);
        } else {
          lines.push(pad + '- ' + yamlScalar(item));
        }
      });
      return;
    }
    if (value && typeof value === 'object') {
      Object.keys(value).forEach(function (key) {
        var item = value[key];
        if (item === undefined) return;
        if (Array.isArray(item) && item.every(function (entry) {
          return entry === null || typeof entry !== 'object';
        })) {
          lines.push(pad + key + ': [' + item.map(yamlScalar).join(', ') + ']');
        } else if (item && typeof item === 'object') {
          lines.push(pad + key + ':');
          yamlBlock(item, indent + 2, lines);
        } else {
          lines.push(pad + key + ': ' + yamlScalar(item));
        }
      });
      return;
    }
    lines.push(pad + yamlScalar(value));
  }

  /** mcp.json 里的第一条 server：登记命令与参数。读不出来就不写 config，交给引擎按来源推。 */
  function mcpConfigOf(resource) {
    var file = filesOf(resource).filter(function (item) {
      return /\.json$/i.test(item.path);
    })[0];
    if (!file) return null;
    var parsed;
    try {
      parsed = JSON.parse(file.content);
    } catch (error) {
      return null;
    }
    var servers = parsed && parsed.mcpServers;
    if (!servers || typeof servers !== 'object') return null;
    var name = Object.keys(servers)[0];
    if (!name) return null;
    var entry = servers[name];
    if (!entry || typeof entry !== 'object') return null;
    var config = {};
    if (typeof entry.command === 'string') config.command = entry.command;
    if (Array.isArray(entry.args)) config.args = entry.args.map(String);
    if (entry.env && typeof entry.env === 'object' && Object.keys(entry.env).length) {
      config.env = entry.env;
    }
    return { transport: str(entry.transport) || 'stdio', config: Object.keys(config).length ? config : null };
  }

  /** 本机 MCP 的包内文件：mcp.json（或它的第一个文件），与 sourceOf 的路径必须一致。 */
  function mcpLocalFileOf(resource) {
    var first = filesOf(resource)[0];
    return first ? packRelative(resource, first.path) : 'mcp.json';
  }

  /** 资源在包内的 source：技能 / 知识 / 提示词 / 配置 / 工具都指向包内文件，只有 MCP 用登记源。 */
  function sourceOf(resource) {
    var id = str(resource.id);
    switch (resource.type) {
      case 'skill':
        return './skills/' + id;
      case 'knowledge':
      case 'prompt':
        return './resources/' + id + '.md';
      case 'config':
        return './config/' + id;
      case 'tool2':
        return './tools/' + id;
      case 'mcp': {
        var ref = str(resource.source && resource.source.ref);
        if (/^(npm|pypi|github|https?):/.test(ref)) return ref;
        // 本机 / 库里的 MCP：没有可写的登记源，就把 mcp.json 当包内来源（引擎按 config 里的命令登记）
        return './mcp/' + id + '/' + mcpLocalFileOf(resource);
      }
      default:
        return './resources/' + id + '.md';
    }
  }

  /** tool2 的命令表：资源自带 commands 就用；否则按包里的可执行文件各建一条。 */
  function commandsOf(resource) {
    var declared = list(resource.commands).filter(function (command) {
      return command && str(command.name);
    });
    if (declared.length) return declared;
    return filesOf(resource)
      .filter(function (file) {
        return /\.(c|m)?js$|\.py$|\.sh$/i.test(file.path);
      })
      .map(function (file) {
        var rel = packRelative(resource, file.path);
        var name = basename(rel).replace(/\.[^.]+$/, '').replace(/[^a-z0-9-]+/gi, '-').toLowerCase();
        var runtime = /\.(c|m)?js$/i.test(rel) ? 'node' : /\.py$/i.test(rel) ? 'python' : 'shell';
        return {
          name: name || 'run',
          exec: rel,
          runtime: runtime,
          usage: str(resource.summary) || str(resource.name) || name
        };
      });
  }

  /** 清单里的 verify 段：脚本路径改写成安装后的位置，`packhub verify` 才真跑得起来。 */
  function verifyEntryOf(entry, pack) {
    var out = { type: str(entry.type) || 'command' };
    if (Array.isArray(entry.run)) {
      var run = entry.run.map(String);
      var wanted = scriptPathOf(run);
      var index = run.indexOf(wanted);
      var owner = null;
      resourcesOf(pack).forEach(function (resource) {
        if (owner) return;
        var file = filesOf(resource).filter(function (item) {
          return item.path === wanted || basename(item.path) === basename(wanted);
        })[0];
        if (file) owner = { resource: resource, file: file };
      });
      if (owner && index >= 0) {
        var rel = packRelative(owner.resource, owner.file.path);
        if (owner.resource.type === 'skill') run[index] = '${layout.skillsDir}/' + owner.resource.id + '/' + rel;
        else if (owner.resource.type === 'knowledge') run[index] = '${layout.knowledgeDir}/' + owner.resource.id + '.md';
        else if (owner.resource.type === 'prompt') run[index] = '${layout.promptsDir}/' + owner.resource.id + '.md';
        // tool2 的执行体落在缓存区的 tools/<id> 下（见内核 kinds.ts 的 toolRoot）
        else if (owner.resource.type === 'tool2') run[index] = '${layout.cacheDir}/tools/' + owner.resource.id + '/' + rel;
      }
      out.run = run;
      return out;
    }
    if (str(entry.path)) out.path = str(entry.path);
    return out;
  }

  function packYamlOf(pack, version) {
    var v = str(version) || str(pack && pack.version);
    var lines = [];
    var resources = resourcesOf(pack)
      .slice()
      .sort(function (a, b) {
        return str(a.id) < str(b.id) ? -1 : str(a.id) > str(b.id) ? 1 : 0;
      });

    lines.push('apiVersion: packhub.dev/v0');
    lines.push('kind: Pack');
    lines.push('');
    lines.push('metadata:');
    lines.push('  name: ' + yamlScalar(str(pack && pack.slug)));
    lines.push('  version: ' + yamlScalar(v));
    lines.push('  title: ' + yamlScalar(str(pack && pack.title)));
    lines.push('  description: ' + yamlScalar(str(pack && pack.promise)));
    if (str(pack && pack.license)) lines.push('  license: ' + yamlScalar(pack.license));
    // 交给 registry 就是给它进公共索引的资格；私有包不走这条交接
    lines.push('  visibility: public');
    lines.push('');
    lines.push('requires:');
    lines.push('  packhub: ">=0.0.1 <0.1"');
    lines.push('');
    lines.push('resources:');

    resources.forEach(function (resource) {
      lines.push('  - id: ' + yamlScalar(str(resource.id)));
      lines.push('    type: ' + yamlScalar(str(resource.type)));
      lines.push('    source: ' + yamlScalar(sourceOf(resource)));
      if (resource.type === 'mcp') {
        var mcp = mcpConfigOf(resource);
        lines.push('    transport: ' + yamlScalar(mcp ? mcp.transport : 'stdio'));
        if (mcp && mcp.config) {
          lines.push('    config:');
          yamlBlock(mcp.config, 6, lines);
        }
      }
      if (resource.type === 'tool2') {
        var commands = commandsOf(resource);
        if (commands.length) {
          lines.push('    commands:');
          commands.forEach(function (command) {
            lines.push('      - name: ' + yamlScalar(command.name));
            if (str(command.exec)) lines.push('        exec: ' + yamlScalar(command.exec));
            if (str(command.runtime)) lines.push('        runtime: ' + yamlScalar(command.runtime));
            lines.push('        usage: ' + yamlScalar(command.usage));
          });
        }
      }
      var provides = unique(list(resource.provides).map(String));
      var needs = unique(list(resource.needs).map(String));
      if (provides.length) lines.push('    provides: [' + provides.map(yamlScalar).join(', ') + ']');
      if (needs.length) lines.push('    needs: [' + needs.map(yamlScalar).join(', ') + ']');
      lines.push('');
    });

    var verify = list(pack && pack.verify).filter(function (entry) {
      return entry && str(entry.type);
    });
    if (verify.length) {
      lines.push('verify:');
      verify.forEach(function (entry) {
        var normalized = verifyEntryOf(entry, pack);
        lines.push('  - type: ' + yamlScalar(normalized.type));
        if (Array.isArray(normalized.run)) {
          lines.push('    run: ' + JSON.stringify(normalized.run));
        }
        if (str(normalized.path)) lines.push('    path: ' + yamlScalar(normalized.path));
      });
    }

    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines.join('\n') + '\n';
  }

  /* ================================================================ verify.json */

  /**
   * Studio 排练记录：不是 registry 的 verify 报告，也不冒充它。
   * registry 收到包后会重新验证并生成 verify.json；zip 里这份只是作者的排练留档。
   */
  function verifyJsonOf(pack, rehearsal, version) {
    var host = rehearsal && str(rehearsal.host);
    var live = checksOf(pack, host || undefined);
    var checks = rehearsal && Array.isArray(rehearsal.checks) && rehearsal.checks.length
      ? rehearsal.checks
      : live.checks;
    var outcomes = rehearsal && Array.isArray(rehearsal.outcomes) && rehearsal.outcomes.length
      ? rehearsal.outcomes
      : live.outcomes;
    var counters = {};
    var report = {
      apiVersion: 'packhub.dev/studio-rehearsal/v0',
      provenance: 'packhub-studio',
      authoritative: false,
      note: '作者端排练记录，不是 registry 的 verify 报告；registry 会重新验证并生成 verify.json。',
      pack: str(pack && pack.slug) + '@' + (str(version) || str(pack && pack.version)),
      contentHash: contentHashOf(pack),
      studioPlanHash: planHashOf(pack, host || undefined),
      ok: checks.every(function (item) {
        return item.status !== 'fail';
      }),
      checks: checks.map(function (item, index) {
        return {
          index: index,
          type: str(item.type) || str(item.id),
          status: str(item.status) || 'pass',
          detail: str(item.detail)
        };
      }),
      outcomes: outcomes.map(function (item) {
        var op = str(item.op) || 'write';
        counters[op] = (counters[op] || 0) + 1;
        return {
          actionId: op + '#' + counters[op],
          op: op,
          status: 'done',
          detail: str(item.detail)
        };
      }),
      verifiedAt: rehearsal && str(rehearsal.ranAt) ? str(rehearsal.ranAt) : new Date().toISOString(),
      env: {
        runtime: 'packhub-studio',
        platform: rehearsal && rehearsal.env && str(rehearsal.env.platform) ? rehearsal.env.platform : 'unknown',
        arch: rehearsal && rehearsal.env && str(rehearsal.env.arch) ? rehearsal.env.arch : 'unknown'
      }
    };
    return JSON.stringify(report, null, 2) + '\n';
  }

  /* ================================================================ 包文件 */

  function packFilesOf(pack, version, rehearsal) {
    var v = str(version) || str(pack && pack.version);
    var files = [{ path: 'packhub.yaml', content: packYamlOf(pack, v) }];
    var resources = resourcesOf(pack)
      .slice()
      .sort(function (a, b) {
        return str(a.id) < str(b.id) ? -1 : str(a.id) > str(b.id) ? 1 : 0;
      });

    resources.forEach(function (resource) {
      var id = str(resource.id);
      var entries = filesOf(resource);
      if (resource.type === 'mcp') {
        var ref = str(resource.source && resource.source.ref);
        // npm / pypi 的 MCP 由引擎按登记源推命令，包里不放 mcp.json；本机来源才把文件带上
        if (!/^(npm|pypi|github|https?):/.test(ref)) {
          entries.forEach(function (file) {
            files.push({ path: 'mcp/' + id + '/' + packRelative(resource, file.path), content: file.content });
          });
        }
        return;
      }
      if (resource.type === 'skill' || resource.type === 'tool2') {
        var root = resource.type === 'skill' ? 'skills/' : 'tools/';
        entries.forEach(function (file) {
          files.push({ path: root + id + '/' + packRelative(resource, file.path), content: file.content });
        });
        return;
      }
      if (resource.type === 'knowledge' || resource.type === 'prompt') {
        var primary = primaryFileOf(resource);
        files.push({ path: 'resources/' + id + '.md', content: primary.content });
        entries
          .filter(function (file) {
            return file.path !== primary.path;
          })
          .forEach(function (file) {
            files.push({ path: 'resources/' + id + '/' + packRelative(resource, file.path), content: file.content });
          });
        return;
      }
      if (resource.type === 'config') {
        var main = primaryFileOf(resource);
        files.push({ path: 'config/' + id, content: main.content });
        entries
          .filter(function (file) {
            return file.path !== main.path;
          })
          .forEach(function (file) {
            files.push({ path: 'config/' + id + '/' + packRelative(resource, file.path), content: file.content });
          });
        return;
      }
      entries.forEach(function (file) {
        files.push({ path: 'resources/' + id + '/' + packRelative(resource, file.path), content: file.content });
      });
    });

    files.push({ path: 'rehearsal.json', content: verifyJsonOf(pack, rehearsal, v) });
    return files;
  }

  /* ================================================================ zip */

  var CRC_TABLE = null;

  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Int32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        CRC_TABLE[n] = c;
      }
    }
    var crc = -1;
    for (var i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
    return (crc ^ -1) >>> 0;
  }

  function concatBytes(chunks) {
    var total = 0;
    chunks.forEach(function (chunk) {
      total += chunk.length;
    });
    var out = new Uint8Array(total);
    var offset = 0;
    chunks.forEach(function (chunk) {
      out.set(chunk, offset);
      offset += chunk.length;
    });
    return out;
  }

  /** 固定的 DOS 时间（1980-01-01 00:00）：同一份内容每次打出来的字节一样，重交不会换哈希。 */
  var DOS_TIME = 0;
  var DOS_DATE = 0x0021;

  function header(bytes, extra) {
    var view = new DataView(bytes.buffer);
    extra(view);
    return bytes;
  }

  /**
   * zip（store-only：不压缩，method 0）+ CRC32，文件名 UTF-8（通用标志位 bit 11）。
   * 不压缩不是省事：包里的都是小文本，压缩会牵进 deflate 实现；
   * 解压工具（Windows 资源管理器、unzip、7z）对 store-only 都认。
   */
  function zipOf(files) {
    var entries = list(files).map(function (file) {
      var name = utf8Bytes(posixPath(file && file.path));
      var data = utf8Bytes(String(file && file.content != null ? file.content : ''));
      return { name: name, data: data, crc: crc32(data), offset: 0 };
    });

    var chunks = [];
    var offset = 0;
    entries.forEach(function (entry) {
      entry.offset = offset;
      var local = header(new Uint8Array(30), function (view) {
        view.setUint32(0, 0x04034b50, true);
        view.setUint16(4, 20, true);
        view.setUint16(6, 0x0800, true);
        view.setUint16(8, 0, true);
        view.setUint16(10, DOS_TIME, true);
        view.setUint16(12, DOS_DATE, true);
        view.setUint32(14, entry.crc, true);
        view.setUint32(18, entry.data.length, true);
        view.setUint32(22, entry.data.length, true);
        view.setUint16(26, entry.name.length, true);
        view.setUint16(28, 0, true);
      });
      chunks.push(local, entry.name, entry.data);
      offset += local.length + entry.name.length + entry.data.length;
    });

    var centralStart = offset;
    entries.forEach(function (entry) {
      var central = header(new Uint8Array(46), function (view) {
        view.setUint32(0, 0x02014b50, true);
        view.setUint16(4, 20, true);
        view.setUint16(6, 20, true);
        view.setUint16(8, 0x0800, true);
        view.setUint16(10, 0, true);
        view.setUint16(12, DOS_TIME, true);
        view.setUint16(14, DOS_DATE, true);
        view.setUint32(16, entry.crc, true);
        view.setUint32(20, entry.data.length, true);
        view.setUint32(24, entry.data.length, true);
        view.setUint16(28, entry.name.length, true);
        view.setUint16(30, 0, true);
        view.setUint16(32, 0, true);
        view.setUint16(34, 0, true);
        view.setUint16(36, 0, true);
        view.setUint32(38, 0, true);
        view.setUint32(42, entry.offset, true);
      });
      chunks.push(central, entry.name);
      offset += central.length + entry.name.length;
    });

    var eocd = header(new Uint8Array(22), function (view) {
      view.setUint32(0, 0x06054b50, true);
      view.setUint16(4, 0, true);
      view.setUint16(6, 0, true);
      view.setUint16(8, entries.length, true);
      view.setUint16(10, entries.length, true);
      view.setUint32(12, offset - centralStart, true);
      view.setUint32(16, centralStart, true);
      view.setUint16(20, 0, true);
    });
    chunks.push(eocd);
    return concatBytes(chunks);
  }

  /* ================================================================ 交付 */

  function versionOf(pack, version) {
    return str(version) || str(pack && pack.version) || '0.0.0';
  }

  /** 文件名里不能有 `/`：`lvlc233/doc-review` → `lvlc233-doc-review-0.1.0.zip`。 */
  function artifactName(pack, version) {
    var slug = (str(pack && pack.slug) || 'pack').replace(/\//g, '-');
    return slug + '-' + versionOf(pack, version) + '.zip';
  }

  /** 解压后的目录名与 zip 同名（不带后缀），装它用 pal。 */
  function installCommands(pack, version) {
    var base = artifactName(pack, version).replace(/\.zip$/, '');
    return hostsOf(pack).map(function (host) {
      return { host: host, command: 'pnpm pal install ./' + base + ' --host ' + host };
    });
  }

  global.PH_LIB = {
    sha256Base64: sha256Base64,
    tokenInfo: tokenInfo,
    showOf: showOf,
    checksOf: checksOf,
    contentHashOf: contentHashOf,
    planHashOf: planHashOf,
    stateHashOf: stateHashOf,
    packYamlOf: packYamlOf,
    verifyJsonOf: verifyJsonOf,
    packFilesOf: packFilesOf,
    zipOf: zipOf,
    installCommands: installCommands,
    artifactName: artifactName
  };
})(typeof window !== 'undefined' ? window : this);

