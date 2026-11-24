# Pack Development Guide

**Version**: 1.0.0
**Last Updated**: 2026-09-14

This guide explains how to create custom Packs for ai-collab-base.

## Overview

A Pack is a JSON file defining:
- **Metadata**: ID, name, version, category
- **Workflow**: Steps executed in sequence
- **Branches**: Conditional flow control
- **Quality metrics**: Evaluation criteria

## Pack Structure

```json
{
  "metadata": {
    "pack_id": "my-pack-001",
    "pack_name": "My Custom Pack",
    "version": "1.0.0",
    "category": "productivity",
    "description": "What this pack does",
    "designer": "your-name",
    "created_at": "2026-09-14",
    "tags": ["custom", "example"]
  },
  "domain": {
    "primary_domain": "content-creation",
    "language": "zh-CN"
  },
  "workflow": {
    "steps": [
      {
        "id": "step1",
        "name": "Generate content",
        "type": "generation",
        "prompt": "Your prompt here",
        "output_field": "content"
      }
    ]
  },
  "quality_metrics": {
    "metrics": {
      "completeness": {
        "description": "Output completeness",
        "weight": 0.5,
        "min_threshold": 0.7
      }
    }
  }
}
```

## Step Types

| Type | Purpose | Required Fields |
|------|---------|-----------------|
|  | Collect user input | ,  |
|  | AI analysis | ,  |
|  | AI content generation | ,  |
|  | Output validation |  |
|  | Multi-output merge |  |
|  | Performance tracking |  |

### 短回复步骤：声明 `min_output_length`

执行器对 AI 步骤的正文有一道**长度闸门**（默认 50 字，`MIN_AI_CONTENT_LENGTH_DEFAULT`），
用来挡住「流式开头碎片」冒充完整回复。所以**如果这一步要的是短产出**——
一句话开场白、一句标语、一句回声——必须在步骤上显式声明下限：

```json
{
  "id": "step_echo",
  "type": "ai",
  "prompt_template": "请只回复这一句话：你好，Prompt Pack 冒烟自检通过。",
  "config": { "min_output_length": 10 }
}
```

**不声明会发生什么**（2026-11-24 元宝真机实证，台账 N137/N138）：
AI 答得完全正确（22 字），闸门判它「太短」⇒ 这一步失败。
更坏的是失败之后执行器会**在同一个会话里继续等**（不会重发），
而如果那一步本来就不该等，你只会看到一个「明明答对了却失败」的红色步骤。

反面参考：`packs/examples/xiaohongshu_knowledge_creator.json` 的 `step_2_hook` 声明了
`min_output_length: 15`；`packs/examples/external-user-smoke.json` 声明了 `10`。

## Branches

Add conditional logic to workflow:

```json
{
  "id": "step1",
  "branches": [
    {
      "condition_type": "regex_match",
      "target_step": "success_path",
      "regex_config": {
        "pattern": "^SUCCESS:",
        "flags": "i"
      }
    },
    {
      "condition_type": "contains",
      "target_step": "error_path",
      "value": "error"
    }
  ]
}
```

### Condition Types

- : Regex pattern match
- : String contains
- : Exact match
- : Numeric threshold
- : Field exists

## Creating a Pack

### Step 1: Copy Template

```bash
# 结构参考（骨架，需自己补 prompt_template）
cp packs/templates/email-auto-reply.json packs/custom/my-pack.json

# 或者从能跑的示例起步，改起来更快
cp packs/examples/xiaohongshu_knowledge_creator.json packs/custom/my-pack.json
```

> 目录约定（2026-11-03 起）：`packs/examples/` 只放通过 `validate_pack` 的可运行包；
> 没有 `prompt_template` 的结构骨架在 `packs/templates/`，照抄会得到空结果。

### Step 2: Edit Metadata

Update the metadata section:
- : Unique identifier (kebab-case)
- : Human-readable name
- : SemVer (1.0.0)
- : One of predefined categories
- : Clear purpose
- : Search keywords

### Step 3: Define Workflow

Add steps with clear input/output:

```json
{
  "id": "generate_title",
  "name": "Generate Title",
  "type": "generation",
  "prompt": "Generate a title for: {{input}}",
  "output_field": "title",
  "depends_on": ["collect_input"]
}
```

### Step 4: Add Branches (Optional)

For conditional flows:
- success path
- retry path
- error path
- human review path

### Step 5: Test

```bash
# Test in dry-run mode
python -m ai_collab.cli pack validate --file packs/custom/my-pack.json

# Run in sandbox
python -m ai_collab.cli pack execute --file packs/custom/my-pack.json --dry-run
```

## Best Practices

1. **Clear naming**: Use descriptive IDs and names
2. **Versioning**: Follow SemVer
3. **Documentation**: Add clear description
4. **Error handling**: Add error_path branches
5. **Testing**: Test before publishing

## Publishing

Once tested:
1. Add to  directory
2. Commit to git
3. Tag with version
4. Share with community

## Examples

See :
-  - Email responses
-  - Social media
-  - Video content

## Validation Rules

Common validation rules:
- length: Min/max characters
- keywords: Required terms
- format: Regex pattern
- sentiment: Positive/negative
- length_check: Exact word count

## Import Admission

Importing is stricter than "is it valid JSON", but **weaker than the full schema**
in `ai_collab/pack/schema_validator.py`. The extension only rejects what it cannot run:

| Check | Why it is here |
|---|---|
| `metadata.pack_id` non-empty | the single id track — without it the Pack cannot be selected, executed, or deleted |
| `workflow.steps` is a **non-empty array** | no steps ⇒ clicking Run fails immediately |
| every step has `id` and `type` | `type` dispatches the executor; `id` is the bookkeeping key for outputs |

`step.name` is **not** required — the executor only copies it into the result for
display. Stylistic requirements (`name`, `domain`, `quality_metrics`, …) belong to the
schema: they make a Pack *well-formed*, not *runnable*. Using them as admission gates
would turn away Packs that work fine.

**Duplicates.** Importing the same `pack_id` twice with the default *merge* strategy
skips the second one and keeps the existing Pack (the status bar says so). Choose
*overwrite* if you actually want to replace it. Storage never holds two Packs with the
same id — if an older version left duplicates behind, the next import or save folds
them (the status bar reports how many were folded).

## Troubleshooting

### Pack will not load

- Check JSON syntax
- Verify metadata fields
- Test with validate command
- If the editor says `导入失败: 缺少 workflow.steps`, the file has no runnable steps —
  see [Import Admission](#import-admission) for the exact three checks

### Steps do not execute

- Check step IDs match
- Verify output_field names
- Check dependency order

## See Also

- [API_DOCUMENTATION.md](API_DOCUMENTATION.md) (TBD)
- [USER_GUIDE.md](USER_GUIDE.md)
- [CHANGELOG.md](../CHANGELOG.md)
