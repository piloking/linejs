"""Apply JVM-extracted schema to packages/types/thrift.ts.

Pipeline position (see sync_jvm.py):
  extract_all -> extract_rpc -> match_names -> apply_thrift

Default rules, mirroring scripts/apk/'s non-destructive scope:
  - Only types reachable from RPC args/result roots are candidates;
    types no thrift field references are pruned.
  - Types whose name could not be resolved against the existing
    thrift.ts (and have no real name from toString / unobfuscated
    descriptor) are discarded. Fields referencing a discarded enum
    fall back to i32, a discarded struct to bare ttype 12.
  - Existing entries are merged additively only: existing field
    definitions are kept verbatim (hand-written code and published
    API names depend on them), candidate fields are added only for
    new fid+name, enum values only added. Enum renames not applied.
  - New resolved types are appended.

--include-all (census merge): every extracted struct/enum is a
candidate, including RPC-unreachable and name-unresolved ones;
unresolved types keep their obfuscated descriptor name (Lmh7/e; ->
mh7_e) so fields referencing them (e.g. AddFriendTracking fid 3
trackingMetaV2) stay lookup-able. Duplicate names (same type in
several packages, e.g. createSession_args x6): the variant matching
the existing entry (else the first) is canonical, identical variants
alias to it, and differing variants are appended under the census
suffixed name (Name__iu8_j) instead of being merged into a
Franken-struct. In both modes a name that
already exists in thrift.ts wins over the APK real name (Profile,
SquareService_*_args, Pb1_C13154r6 for Operation), and conflicts
(same fid, different field name; same enum value, different
constant; ...) keep the existing/first definition and are counted
and listed in apply_report.json.

Nested containers (list<list<string>>, map<string, list<...>>, ...)
are recorded with an elem/value sub-spec, e.g.
  { fid: 5, name: "endPageMainImages", list: 15, elem: { list: 11 } }
  { fid: 2, name: "productTiers", map: 13, key: 11,
    value: { map: "bh7_h0", key: 11 } }
which gen_typedef.ts / gen_struct_types.ts / the rename parser expand
recursively. Map keys that are enums record key: 8 (the existing
thrift.ts convention); the enum identity of a map key is not kept.
"""
import json
import os
import re
from collections import Counter
from pathlib import Path

WORKDIR = os.environ.get("JVM_WORKDIR", ".")
ROOT = Path(__file__).resolve().parents[3]
THRIFT_TS = ROOT / "packages/types/thrift.ts"

TTYPE = {"bool": 2, "byte": 3, "double": 4, "i16": 6, "i32": 8,
         "i64": 10, "string": 11, "binary": 11}
CONTAINER_TTYPE = {"map": 13, "set": 14, "list": 15}


def desc_name(desc):
    """Descriptor -> fallback type name (e.g. Lmh7/e; -> mh7_e)."""
    return re.sub(r"[^A-Za-z0-9_]", "_", desc[1:-1].replace("/", "_")
                  .replace("$", "_"))


def parse_entries(text):
    """Top-level Thrift entries with spans: name -> (start, end, kind, body)."""
    entries = {}
    pat = re.compile(r"\n\t([A-Za-z0-9_$]+): ([\{\[])")
    pos = 0
    while True:
        m = pat.search(text, pos)
        if not m:
            break
        name, opener = m.group(1), m.group(2)
        closer = "}" if opener == "{" else "]"
        depth = 0
        i = m.end() - 1
        while i < len(text):
            if text[i] == opener:
                depth += 1
            elif text[i] == closer:
                depth -= 1
                if depth == 0:
                    break
            i += 1
        # entry span includes trailing comma
        end = i + 1
        if end < len(text) and text[end] == ",":
            end += 1
        entries[name] = (m.start() + 1, end,
                         "enum" if opener == "{" else "struct",
                         text[m.end() - 1:i + 1])
        pos = end
    return entries


def parse_enum_body(body):
    """Enum entry body -> {value: constant name}."""
    return {int(v): n for v, n in re.findall(r'"(-?\d+)": "([^"]+)"', body)}


def parse_struct_body(body):
    """Struct entry body -> {fid: raw field body text}.

    Brace-depth scan so nested elem/value sub-specs stay inside
    their field instead of looking like separate fields.
    """
    fields = {}
    i = 0
    while i < len(body):
        if body[i] != "{":
            i += 1
            continue
        depth = 0
        j = i
        while j < len(body):
            if body[j] == "{":
                depth += 1
            elif body[j] == "}":
                depth -= 1
                if depth == 0:
                    break
            j += 1
        fb = body[i + 1:j]
        fid = re.search(r"fid: (\d+)", fb)
        if fid:
            fields[int(fid.group(1))] = fb
        i = j + 1
    return fields


def spec_text(val):
    """Spec value -> TS literal (int, str, True, or nested dict)."""
    if val is True:
        return "true"
    if isinstance(val, int):
        return str(val)
    if isinstance(val, dict):
        inner = ", ".join(f"{k}: {spec_text(v)}" for k, v in val.items())
        return "{ " + inner + " }"
    return f'"{val}"'


def field_lines(fid, name, spec):
    """spec: list of (key, value); value int/str/True/dict (nested)."""
    out = ["\t\t{", f"\t\t\tfid: {fid},", f'\t\t\tname: "{name}",']
    for key, val in spec:
        out.append(f"\t\t\t{key}: {spec_text(val)},")
    out.append("\t\t},")
    return out


def split_top(inner):
    """Split a map<...> body at its top-level comma."""
    depth = 0
    for i, ch in enumerate(inner):
        if ch == "<":
            depth += 1
        elif ch == ">":
            depth -= 1
        elif ch == "," and depth == 0:
            return inner[:i].strip(), inner[i + 1:].strip()
    raise ValueError(inner)


def main():
    """Prune/discard (or --include-all), merge into thrift.ts."""
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--show-unresolved", action="store_true",
                    help="print discarded name-unresolved types")
    ap.add_argument("--include-all", action="store_true",
                    help="census merge: keep RPC-unreachable and "
                         "name-unresolved types (obfuscated "
                         "descriptor names) and merge duplicate "
                         "names additively")
    args = ap.parse_args()

    d = json.load(open(os.path.join(WORKDIR, "schema.json")))
    names = json.load(open(os.path.join(WORKDIR, "names.json")))
    resolved = names.get("resolved", {})
    structs = {r["desc"]: r for r in d["structs"]}
    enums = {e["desc"]: e for e in d["enums"]}

    text = THRIFT_TS.read_text()
    entries = parse_entries(text)

    # reachability from RPC args/result roots
    adj = {}
    for r in d["structs"]:
        s = set()
        for f in r["fields"]:
            s.update(re.findall(r"(?:struct|enum) (L[^;>]+;)",
                                f["read_type"]))
        adj[r["desc"]] = s
    roots = [r["desc"] for r in d["structs"]
             if (r.get("real_name") or "").endswith(("_args", "_result"))]
    seen = set()
    stack = list(roots)
    while stack:
        x = stack.pop()
        if x in seen:
            continue
        seen.add(x)
        stack.extend(adj.get(x, ()))
    if args.include_all:
        pruned = []
        seen = set(structs) | set(enums)
    else:
        pruned = [x for x in list(structs) + list(enums) if x not in seen]

    # name assignment: an existing thrift.ts name wins over the APK
    # real name, so hand-written code keeps resolving (Profile not
    # GetProfileResponse, SquareService_* not bare *_args).
    real_counts = Counter(r["real_name"] for r in d["structs"]
                          if r.get("real_name"))

    def resolved_name(desc):
        """Resolved thrift.ts name for a descriptor, or None."""
        if desc in resolved and resolved[desc]["name"] in entries:
            return resolved[desc]["name"]
        r = structs.get(desc)
        if r:
            if r.get("real_name") and real_counts[r["real_name"]] == 1:
                return r["real_name"]
            if desc in resolved and resolved[desc]["name"] != "_any":
                return resolved[desc]["name"]
            if r.get("real_name"):
                return r["real_name"]  # duplicate: merged by caller
            return desc_name(desc) if args.include_all else None
        e = enums.get(desc)
        if e:
            if desc in resolved:
                return resolved[desc]["name"]
            simple = desc[1:-1].rsplit("/", 1)[-1]
            pkg = desc[1:-1].rsplit("/", 1)[0]
            if len(pkg) > 12:
                return simple
            return desc_name(desc) if args.include_all else None
        return None

    base_name_of = {}
    discarded = []
    for desc in sorted(seen):
        name = resolved_name(desc)
        if name is None:
            discarded.append(desc)
        else:
            base_name_of[desc] = name

    def signature(desc):
        """Definition signature with references by base name, so
        per-package copies of the same type compare identical."""
        if desc in enums:
            return tuple(sorted(
                (c["fields"]["value"], c["name"])
                for c in enums[desc]["constants"]))
        return tuple(sorted(
            (f["fid"], f["name"], re.sub(
                r"(?:struct|enum) (L[^;>]+;)",
                lambda m: base_name_of.get(m.group(1), m.group(1)),
                f["read_type"]))
            for f in structs[desc]["fields"]))

    def existing_score(name, desc):
        """How well a variant matches the existing thrift.ts entry."""
        if name not in entries:
            return 0
        _, _, kind, body = entries[name]
        if desc in enums:
            if kind != "enum":
                return -1
            existing = parse_enum_body(body)
            return sum(1 for c in enums[desc]["constants"]
                       if existing.get(c["fields"]["value"]) == c["name"])
        if kind != "struct":
            return -1
        existing = {}
        for fid, fb in parse_struct_body(body).items():
            nm = re.search(r'name: "([^"]+)"', fb)
            if nm:
                existing[fid] = nm.group(1)
        return sum(1 for f in structs[desc]["fields"]
                   if existing.get(f["fid"]) == f["name"])

    # Duplicate names among candidates (same type in several
    # packages): the variant matching the existing entry (else the
    # first) is canonical under the plain name, identical variants
    # alias to it, and --include-all appends differing variants
    # under the census suffixed name (Name__iu8_j). The default
    # mode aliases every duplicate to the canonical entry.
    groups = {}
    for desc, name in sorted(base_name_of.items()):
        groups.setdefault(name, []).append(desc)
    name_of = {}
    by_name = {}
    aliased = []
    suffixed = []
    for name, descs in sorted(groups.items()):
        # max() keeps the first on ties; descs is desc-sorted
        canonical = max(descs, key=lambda x: existing_score(name, x))
        canon_sig = signature(canonical)
        for desc in descs:
            if desc == canonical:
                final = name
            elif not args.include_all or signature(desc) == canon_sig:
                final = name
                aliased.append(desc)
            else:
                final = f"{name}__{desc_name(desc)}"
                suffixed.append(desc)
            name_of[desc] = final
            if desc == canonical or final != name:
                # one descriptor per final name; aliased duplicates
                # need no entry of their own
                by_name.setdefault(final, [desc])

    def ref_value(t):
        """Non-container type -> (name-or-ttype, is_binary)."""
        t = t.strip()
        if t in TTYPE:
            return TTYPE[t], t == "binary"
        m = re.fullmatch(r"(?:struct|enum) (L[^;>]+;)", t)
        if m:
            desc = m.group(1)
            if desc in name_of:
                return name_of[desc], False
            # discarded: enum -> i32, struct -> bare ttype 12
            return (8 if desc in enums else 12), False
        raise ValueError(t)

    def type_spec(t, ttype_hint=None):
        """Extracted type string -> thrift.ts spec [(key, value), ...]."""
        t = t.strip()
        for kw in ("list", "set"):
            if t.startswith(kw + "<") and t.endswith(">"):
                # TField ttype is authoritative for set (14) vs
                # list (15) at the top level; the read trace
                # cannot distinguish them
                if ttype_hint in (14, 15):
                    kw = {14: "set", 15: "list"}[ttype_hint]
                inner = t[t.index("<") + 1:-1]
                if re.match(r"(?:list|set|map)<", inner.strip()):
                    sub = dict(type_spec(inner))
                    return [(kw, CONTAINER_TTYPE[
                        next(k for k in sub if k in CONTAINER_TTYPE)]),
                            ("elem", sub)]
                val, binary = ref_value(inner)
                spec = [(kw, val)]
                if binary:
                    spec.append(("binary", True))
                return spec
        if t.startswith("map<") and t.endswith(">"):
            kt, vt = split_top(t[4:-1])
            kval, _ = ref_value(kt)
            if isinstance(kval, str):
                # enum map key: existing thrift.ts convention is
                # key: 8; a struct key cannot occur on the wire
                kval = 8 if any(name_of.get(x) == kval for x in enums) \
                    else 12
            if re.match(r"(?:list|set|map)<", vt):
                sub = dict(type_spec(vt))
                return [("map", CONTAINER_TTYPE[
                    next(k for k in sub if k in CONTAINER_TTYPE)]),
                        ("key", kval), ("value", sub)]
            vval, binary = ref_value(vt)
            spec = [("map", vval), ("key", kval)]
            if binary:
                spec.append(("binary", True))
            return spec
        if t in TTYPE:
            spec = [("type", TTYPE[t])]
            if t == "binary":
                spec.append(("binary", True))
            return spec
        val, _ = ref_value(t)
        if isinstance(val, str):
            return [("struct", val)]
        return [("type", val)]

    stats = Counter()
    conflicts = []
    replacements = []  # (start, end, new_text)
    additions = []

    def conflict(kind, name, detail):
        stats[f"conflict-{kind}"] += 1
        conflicts.append({"kind": kind, "type": name, "detail": detail})

    # gen_typedef.ts hardcodes these aliases in line_types.ts header;
    # adding a type with the same name would conflict on export
    alias_names = {"Operation", "ContactRelation"}
    for name, descs in sorted(by_name.items()):
        if name in alias_names and name not in entries:
            stats["types-skipped-alias-conflict"] += 1
            continue
        if descs[0] in enums:
            consts = {}
            for desc in descs:
                for c in enums[desc]["constants"]:
                    v, n = c["fields"]["value"], c["name"]
                    if v in consts and consts[v] != n:
                        conflict("enum-value", name,
                                 f"{v}: {consts[v]} vs {n} ({desc})")
                    elif n in consts.values() and \
                            [k for k, x in consts.items() if x == n] != [v]:
                        conflict("enum-name", name,
                                 f"{n}: duplicate value {v} ({desc})")
                    else:
                        consts.setdefault(v, n)
            if name in entries:
                start, end, kind, body = entries[name]
                if kind != "enum":
                    stats["kind-mismatch"] += 1
                    conflict("kind", name, "candidate enum, existing struct")
                    continue
                existing = parse_enum_body(body)
                merged = dict(existing)
                added = 0
                for v, n in sorted(consts.items()):
                    if v in merged:
                        if merged[v] != n:
                            conflict("enum-value", name,
                                     f"{v}: existing {merged[v]} "
                                     f"vs candidate {n}")
                    elif n in merged.values():
                        conflict("enum-name", name,
                                 f"{n}: candidate value {v} vs existing "
                                 f"{[k for k, x in merged.items() if x == n]}")
                    else:
                        merged[v] = n
                        added += 1
                if added:
                    lines = [f"\t{name}: {{"]
                    for v in sorted(merged):
                        lines.append(f'\t\t"{v}": "{merged[v]}",')
                    lines.append("\t},")
                    replacements.append((start, end, "\n".join(lines)))
                    stats["enum-values-added"] += added
                    stats["enums-updated"] += 1
            else:
                lines = [f"\t{name}: {{"]
                for v in sorted(consts):
                    lines.append(f'\t\t"{v}": "{consts[v]}",')
                lines.append("\t},")
                additions.append("\n".join(lines))
                stats["enums-added"] += 1
                stats["enum-values-in-new-enums"] += len(consts)
        else:
            cand = {}       # fid -> (field name, rendered lines)
            cand_names = {}  # field name -> fid
            for desc in descs:
                for f in structs[desc]["fields"]:
                    # field referencing a discarded struct type is
                    # dropped (bare ttype 12 cannot be represented
                    # in thrift.ts); an existing field with the same
                    # fid is kept by the merge
                    refs = re.findall(r"struct (L[^;>]+;)",
                                      f["read_type"])
                    if any(x not in name_of for x in refs):
                        stats["fields-dropped-discarded-ref"] += 1
                        continue
                    fid, fname = f["fid"], f["name"]
                    if fid in cand:
                        if cand[fid][0] != fname:
                            conflict("field-fid", name,
                                     f"fid {fid}: {cand[fid][0]} vs "
                                     f"{fname} ({desc})")
                        continue
                    if fname in cand_names:
                        conflict("field-name", name,
                                 f"{fname}: fid {cand_names[fname]} vs "
                                 f"fid {fid} ({desc})")
                        continue
                    cand[fid] = (fname, field_lines(
                        fid, fname, type_spec(f["read_type"], f["ttype"])))
                    cand_names[fname] = fid
            if name in entries:
                start, end, kind, body = entries[name]
                if kind != "struct":
                    stats["kind-mismatch"] += 1
                    conflict("kind", name, "candidate struct, existing enum")
                    continue
                existing = parse_struct_body(body)
                existing_names = {}
                for fid, fb in existing.items():
                    nm = re.search(r'name: "([^"]+)"', fb)
                    if nm:
                        existing_names[nm.group(1)] = fid
                # Additive only: existing field definitions are
                # kept verbatim (hand-written code and published
                # API names depend on them); candidate fields are
                # added only for new fid+name.
                lines = [f"\t{name}: ["]
                changed = False
                for fid in sorted(set(existing) | set(cand)):
                    if fid in existing:
                        nm = re.search(r'name: "([^"]+)"', existing[fid])
                        if fid in cand and nm and \
                                nm.group(1) != cand[fid][0]:
                            conflict(
                                "field-fid", name,
                                f"fid {fid}: existing {nm.group(1)} "
                                f"vs candidate {cand[fid][0]}")
                            lines.append("\t\t{" + existing[fid] + "\t\t},")
                        elif fid in cand and (
                                not re.search(
                                    r"\b(?:type|struct|list|set|map):",
                                    existing[fid])
                                or '"_any"' in existing[fid]):
                            # Existing spec is incomplete (bare
                            # fid/name[/key] nested-container
                            # placeholder, or struct/list "_any"):
                            # complete it from census.
                            lines.append("\n".join(cand[fid][1]))
                            stats["fields-completed"] += 1
                            changed = True
                        else:
                            lines.append("\t\t{" + existing[fid] + "\t\t},")
                    elif cand[fid][0] in existing_names:
                        stats["fields-skipped-duplicate-name"] += 1
                        conflict("field-name", name,
                                 f"{cand[fid][0]}: existing fid "
                                 f"{existing_names[cand[fid][0]]} vs "
                                 f"candidate fid {fid}")
                    else:
                        lines.append("\n".join(cand[fid][1]))
                        stats["fields-added"] += 1
                        changed = True
                lines.append("\t],")
                if changed:
                    replacements.append((start, end, "\n".join(lines)))
                    stats["structs-updated"] += 1
            else:
                lines = [f"\t{name}: ["]
                for fid in sorted(cand):
                    lines.append("\n".join(cand[fid][1]))
                lines.append("\t],")
                additions.append("\n".join(lines))
                stats["structs-added"] += 1
                stats["fields-in-new-structs"] += len(cand)

    stats["pruned-unreferenced"] = len(pruned)
    stats["discarded-unresolved"] = len(discarded)
    stats["aliased-duplicates"] = len(aliased)
    stats["suffixed-duplicates"] = len(suffixed)
    stats["conflicts-total"] = len(conflicts)
    report = {"stats": dict(stats), "discarded": discarded,
              "pruned": pruned, "conflicts": conflicts,
              "suffixed": suffixed}
    with open(os.path.join(WORKDIR, "apply_report.json"), "w") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
    print(json.dumps(dict(stats), indent=1))
    if args.show_unresolved:
        print(f"unresolved discarded ({len(discarded)}):")
        for desc in discarded:
            if desc in structs:
                r = structs[desc]
                print(f"  {desc} {r.get('real_name') or '(unnamed)'}"
                      f" fields={[f['name'] for f in r['fields']]}")
            else:
                consts = [c["name"] for c in enums[desc]["constants"]]
                print(f"  {desc} enum constants={consts}")

    if args.dry_run:
        print("(dry-run: thrift.ts untouched)")
        return

    for start, end, new_text in sorted(replacements, reverse=True):
        text = text[:start] + new_text + text[end:]
    if additions:
        marker = "\n};\nexport function parseEnum"
        idx = text.rindex(marker)
        text = (text[:idx] + "\n" + "\n".join(additions) + text[idx:])
    THRIFT_TS.write_text(text)
    print(f"wrote {THRIFT_TS} ({len(text)} bytes)")


if __name__ == "__main__":
    main()
