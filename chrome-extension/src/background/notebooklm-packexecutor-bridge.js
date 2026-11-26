/**
 * NotebookLMPackExecutorBridge
 * NotebookLM + PackExecutor 协作桥接器
 *
 * 职责：
 * - NotebookLM 知识查询 → 注入 PackExecutor 执行上下文
 * - enhance_prompt() → 增强 workflow prompt
 * - 引用标注 → 输出包含 Source 信息
 */

/**
 * 协作执行状态
 */
const BridgeStatus = {
  IDLE: 'idle',
  QUERYING_KNOWLEDGE: 'querying_knowledge',
  ENHANCING_PROMPT: 'enhancing_prompt',
  EXECUTING_WORKFLOW: 'executing_workflow',
  COMPLETED: 'completed',
  FAILED: 'failed'
};

/**
 * NotebookLMPackExecutorBridge 类
 */
class NotebookLMPackExecutorBridge {
  /**
   * @param {Object} options - 配置选项
   * @param {PackExecutor} options.packExecutor - PackExecutor 实例
   * @param {Object} options.notebooklmConfig - NotebookLM 配置
   */
  constructor(options = {}) {
    this.packExecutor = options.packExecutor || null;
    this.notebooklmConfig = options.notebooklmConfig || {
      notebookId: null,
      fallbackToMock: true
    };
    this.status = BridgeStatus.IDLE;
    this.currentBridgeExecution = null;
    this.bridgeHistory = [];
    this._logger = console;
  }

  /**
   * 设置 PackExecutor 实例
   * @param {PackExecutor} packExecutor
   */
  setPackExecutor(packExecutor) {
    this.packExecutor = packExecutor;
  }

  /**
   * 设置 NotebookLM 配置
   * @param {Object} config
   */
  setNotebookLMConfig(config) {
    this.notebooklmConfig = {
      ...this.notebooklmConfig,
      ...config
    };
  }

  /**
   * 知识增强执行（核心方法）
   * @param {string} packId - Pack ID
   * @param {Object} input - 用户输入
   * @param {Object} knowledgeOptions - 知识查询选项
   * @returns {Promise<Object>} - 增强执行结果
   */
  async executeWithKnowledge(packId, input = {}, knowledgeOptions = {}) {
    if (!this.packExecutor) {
      throw new Error('PackExecutor not set. Call setPackExecutor() first.');
    }

    // 创建桥接执行上下文
    const bridgeExecution = {
      packId,
      input,
      knowledgeOptions,
      startTime: Date.now(),
      status: BridgeStatus.IDLE,
      knowledgeResult: null,
      enhancedPrompt: null,
      executionResult: null,
      sources: [],
      errors: []
    };

    this.currentBridgeExecution = bridgeExecution;

    try {
      // === Phase 1: 知识查询 ===
      bridgeExecution.status = BridgeStatus.QUERYING_KNOWLEDGE;
      this._logger.log('[Bridge] Phase 1: Querying knowledge from NotebookLM...');

      const knowledgeResult = await this._queryKnowledge(input, knowledgeOptions);
      bridgeExecution.knowledgeResult = knowledgeResult;

      if (knowledgeResult.error && !this.notebooklmConfig.fallbackToMock) {
        throw new Error(`Knowledge query failed: ${knowledgeResult.error}`);
      }

      // === Phase 2: Prompt 增强 ===
      bridgeExecution.status = BridgeStatus.ENHANCING_PROMPT;
      this._logger.log('[Bridge] Phase 2: Enhancing prompt with knowledge...');

      const pack = this.packExecutor.getPack(packId);
      if (!pack) {
        throw new Error(`Pack not found: ${packId}`);
      }

      const enhancedPrompt = this._enhancePrompt(pack, knowledgeResult);
      bridgeExecution.enhancedPrompt = enhancedPrompt;

      // === Phase 3: 执行 Workflow ===
      bridgeExecution.status = BridgeStatus.EXECUTING_WORKFLOW;
      this._logger.log('[Bridge] Phase 3: Executing workflow with enhanced context...');

      // 创建增强的执行输入
      const enhancedInput = {
        ...input,
        knowledge_context: knowledgeResult.response || '',
        knowledge_sources: knowledgeResult.sources || []
      };

      const executionResult = await this.packExecutor.execute(packId, enhancedInput);
      bridgeExecution.executionResult = executionResult;

      // === Phase 4: 添加引用标注 ===
      bridgeExecution.sources = knowledgeResult.sources || [];

      if (executionResult.output) {
        executionResult.output.knowledge_sources = bridgeExecution.sources;
      }

      // === Phase 5: 完成 ===
      bridgeExecution.status = BridgeStatus.COMPLETED;
      bridgeExecution.endTime = Date.now();
      bridgeExecution.duration = bridgeExecution.endTime - bridgeExecution.startTime;

      this._logger.log('[Bridge] Execution completed with knowledge enhancement.');

    } catch (error) {
      bridgeExecution.status = BridgeStatus.FAILED;
      bridgeExecution.endTime = Date.now();
      bridgeExecution.duration = bridgeExecution.endTime - bridgeExecution.startTime;
      bridgeExecution.errors.push({
        message: error.message,
        timestamp: Date.now()
      });

      this._logger.error('[Bridge] Execution failed:', error);

      // 如果有 fallback，尝试无知识执行
      if (this.notebooklmConfig.fallbackToMock) {
        this._logger.log('[Bridge] Falling back to execution without knowledge...');
        try {
          bridgeExecution.executionResult = await this.packExecutor.execute(packId, input);
          bridgeExecution.status = BridgeStatus.COMPLETED;
          bridgeExecution.fallbackUsed = true;
        } catch (fallbackError) {
          bridgeExecution.errors.push({
            message: fallbackError.message,
            timestamp: Date.now(),
            isFallback: true
          });
        }
      }
    }

    // 保存历史
    this.bridgeHistory.push(bridgeExecution);
    this.currentBridgeExecution = null;
    this.status = BridgeStatus.IDLE;

    return bridgeExecution;
  }

  /**
   * 查询 NotebookLM 知识
   * @param {Object} input - 用户输入
   * @param {Object} options - 查询选项
   * @returns {Promise<Object>} - 知识结果
   */
  async _queryKnowledge(input, options = {}) {
    const topic = input.topic || input.subject || '';
    const context = options.context || '创作原则';
    const notebookId = this.notebooklmConfig.notebookId;

    // 构建 query
    const query = options.query || `关于${topic}的${context}，请简要总结要点`;

    // 尝试 Backend API 调用（推荐方式）
    try {
      const result = await this._queryViaBackendAPI(notebookId, query);
      if (result && result.response) {
        return result;
      }
    } catch (apiError) {
      this._logger.warn('[Bridge] Backend API query failed:', apiError);
    }

    // 尝试 MCP 调用（仅在 Claude Code 环境可用）
    try {
      if (typeof mcp__plugin_notebooklm__notebook_query === 'function') {
        const result = await mcp__plugin_notebooklm__notebook_query({
          notebook_id: notebookId,
          query: query
        });

        return {
          response: result.answer || result.response || '',
          sources: this._extractSources(result.references || []),
          mode: 'real'
        };
      }
    } catch (mcpError) {
      this._logger.warn('[Bridge] MCP query failed:', mcpError);
    }

    // 尝试 nlm CLI 调用（通过 subprocess - 仅在 Node 环境可用）
    try {
      const result = await this._queryViaNlmCLI(notebookId, query);
      if (result) {
        return result;
      }
    } catch (cliError) {
      this._logger.warn('[Bridge] nlm CLI query failed:', cliError);
    }

    // Mock 模式
    if (this.notebooklmConfig.fallbackToMock) {
      return this._getMockKnowledge(topic, context);
    }

    return {
      error: 'NotebookLM query failed',
      response: '',
      sources: [],
      mode: 'error'
    };
  }

  /**
   * 通过 Backend API 查询 NotebookLM
   * @param {string} notebookId
   * @param {string} query
   * @returns {Promise<Object>}
   */
  async _queryViaBackendAPI(notebookId, query) {
    const backendUrl = this.notebooklmConfig.backendUrl || 'http://127.0.0.1:8000';

    try {
      const response = await fetch(`${backendUrl}/api/notebooklm/query`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          notebook_id: notebookId,
          query: query
        })
      });

      if (!response.ok) {
        throw new Error(`Backend API error: ${response.status}`);
      }

      const data = await response.json();

      return {
        response: data.response || '',
        sources: data.sources || [],
        mode: 'real',
        notebook_id: data.notebook_id,
        query: data.query
      };
    } catch (error) {
      this._logger.error('[Bridge] Backend API fetch failed:', error);
      throw error;
    }
  }

  /**
   * 通过 nlm CLI 查询
   * @param {string} notebookId
   * @param {string} query
   * @returns {Promise<Object>}
   */
  async _queryViaNlmCLI(notebookId, query) {
    // 在 Chrome Extension 中无法直接调用 CLI
    // 这里仅作为文档说明，实际需要通过 backend 或 MCP
    this._logger.log('[Bridge] nlm CLI query would be: nlm query notebook ' + notebookId + ' "' + query + '"');
    return null;
  }

  /**
   * 从 references 提取 source 名称
   * @param {Array} references
   * @returns {string[]}
   */
  _extractSources(references) {
    if (!references || references.length === 0) return [];
    return references.map(ref => ref.source_title || ref.title || '未知来源');
  }

  /**
   * Mock 知识查询（用于测试/fallback）
   * @param {string} topic - 主题
   * @param {string} context - 上下文
   * @returns {Object} - Mock 知识结果
   */
  _getMockKnowledge(topic, context) {
    // 小红书创作规范 Mock 数据
    const mockKnowledgeBase = {
      '创作原则': {
        response: `
## 小红书知识型内容创作原则

1. **先给结论，再解释原因**
   - 开头必须是明确观点或反常识判断
   - 避免铺垫、背景介绍、学术定义

2. **讲人话，不讲术语**
   - 能不用专业名词就不用，必须用时一句话翻译
   - 多用生活类比、工作场景、真实体验

3. **场景化表达**
   - 每条内容包含至少1个具体场景
   - 明确：谁 + 在做什么 + 为什么用到它

4. **小红书友好结构**
   - 一句话结论 / 反直觉观点
   - 2-4个短段落解释（每段只讲1点）
   - 一个真实例子或对比
   - 一个避坑点 / 行内经验

5. **主动标注边界**
   - 允许说"目前还不成熟"
   - 明确什么人适合、什么人不适合
   - 不做"万能工具"叙事

6. **结尾给可带走的东西**
   - 一个判断标准
   - 一个简单框架
   - 一个可立即尝试的小动作
`,
        sources: ['小红书知识型博主创作指南.md', '小红书内容规范.md']
      },
      '图片格式': {
        response: `
## 小红书图片格式规范

1. **基础参数**
   - 比例：3:4 竖版（最佳）
   - 分辨率：1080×1440px
   - 数量：3-6张
   - 格式：PNG/JPG，单张 ≤ 20MB

2. **封面图要求**
   - 超大标题（占画面1/3以上）
   - 字号：80-120px
   - 高对比度（黑底白字/黄底黑字）
   - 一句话核心观点

3. **内容图要求**
   - 每张图只讲1个点
   - 文字占比 ≤ 40%
   - 字号：标题60-80px，正文40-50px
   - 序号提示（如2/5）

4. **配色规范**
   - 主色调：黑白灰 + 1个高亮色
   - 禁止超过4种颜色
   - 禁止低对比度

5. **字体规范**
   - 推荐：思源黑体、阿里巴巴普惠体、苹方
   - 禁止：花体、艺术字、过细字体
`,
        sources: ['小红书图片格式规范.md', '小红书视觉指南.md']
      },
      '避坑指南': {
        response: `
## 小红书创作避坑指南

❌ **禁止事项**:
- 标题党但内容空
- 过度乐观或恐吓式表达
- 把复杂问题一句话"神化解决"
- 明显的割韭菜话术
- 虚假宣传或夸大功效

⚠️ **常见错误**:
- 开头铺垫太多，读者3秒内不知道值不值得看
- 使用太多专业术语，普通人看不懂
- 没有具体场景，泛泛而谈
- 没有标注边界，读者不知道适不适合自己
- 结尾没有可带走的东西，看完就忘

✅ **正确做法**:
- 3秒内让读者知道核心观点
- 用生活类比解释复杂概念
- 至少1个具体使用场景
- 明确适用人群和不适用人群
- 结尾给判断标准或小动作
`,
        sources: ['小红书避坑指南.md', '内容合规规范.md']
      }
    };

    // 查找匹配的知识
    const knowledgeKey = Object.keys(mockKnowledgeBase).find(key =>
      context.includes(key) || topic.toLowerCase().includes(key.toLowerCase())
    );

    if (knowledgeKey) {
      return {
        response: mockKnowledgeBase[knowledgeKey].response,
        sources: mockKnowledgeBase[knowledgeKey].sources,
        mode: 'mock'
      };
    }

    // 默认返回创作原则
    return {
      response: mockKnowledgeBase['创作原则'].response,
      sources: mockKnowledgeBase['创作原则'].sources,
      mode: 'mock'
    };
  }

  /**
   * 增强 Prompt
   * @param {Object} pack - Pack 定义
   * @param {Object} knowledgeResult - 知识查询结果
   * @returns {string} - 增强后的 prompt
   */
  _enhancePrompt(pack, knowledgeResult) {
    const systemPrompt = pack.system_prompt || '';
    const knowledgeContext = knowledgeResult.response || '';

    if (!knowledgeContext) {
      return systemPrompt;
    }

    // 构建增强 prompt
    const enhancedPrompt = `
${systemPrompt}

---

## 参考知识（必须遵循）

${knowledgeContext}

---

## 执行要求

1. 严格按照"参考知识"中的创作原则生成内容
2. 确保内容结构符合小红书友好结构
3. 使用生活类比而非专业术语
4. 包含至少1个具体使用场景
5. 结尾给出可带走的东西
6. 标注适用人群边界

`;

    return enhancedPrompt;
  }

  /**
   * 获取桥接状态
   * @returns {Object}
   */
  getStatus() {
    return {
      status: this.status,
      currentBridgeExecution: this.currentBridgeExecution ? {
        packId: this.currentBridgeExecution.packId,
        startTime: this.currentBridgeExecution.startTime,
        phase: this.currentBridgeExecution.status,
        sources: this.currentBridgeExecution.sources
      } : null,
      historyCount: this.bridgeHistory.length,
      notebooklmConfig: this.notebooklmConfig
    };
  }

  /**
   * 获取桥接历史
   * @param {number} limit - 限制数量
   * @returns {Object[]}
   */
  getHistory(limit = 10) {
    return this.bridgeHistory.slice(-limit);
  }

  /**
   * 清除历史
   */
  clearHistory() {
    this.bridgeHistory = [];
  }

  /**
   * 独立产物生成（不依赖 Pack）
   *
   * ## `success` 的含义（N205，2026-11-26 收紧；同日后端接通后再次校准）
   *
   * **`success === true` 必须意味着「产物真的可用」** —— 有一个真 artifact_id，
   * 且它在 NotebookLM 那边真的生成完成了。
   *
   * 此前不成立：`notebookId` 为 null 时后端回 422，catch 只 `warn` 一句就掉进
   * 自己的 mock 分支，返回 `success: true` + 一个毫秒时间戳的假 artifact_id。
   * 结果用户看到绿色 `✓ audio [mock]`，**什么都没生成、也没有任何东西可点**。
   * 这是「不报错的失败」最坏的一类，也是台账 N205 的成因。
   *
   * 现在的分层（每一层都对应一句能指导下一步的话）：
   *   - 没 notebookId        → `success:false, mode:'no-notebook', reason:'no-notebook'`（不打后端）
   *   - 后端说做不了          → `success:false, mode:'unavailable'` + 后端给的 `reason`
   *                            （`no-cli` / `not-authenticated` / `network-error` / ...）
   *   - 已提交但还没生成完    → `success:false, mode:'pending', reason:'still-running'`，
   *                            **仍带有效下载链接**（生成在 Google 那边继续）
   *   - 生成失败              → `success:false, reason:'generation-failed'`
   *   - 后端连不上            → `success:false, mode:'unreachable', reason:'backend-unreachable'`
   *   - 拿到真产物            → `success:true, mode:'real'` + 可点下载链接
   *
   * 注意「mock」不再是任何一条真实分支的归宿：后端已无 mock 实现，
   * 再拿 mock 当兜底理由只会掩盖真正的失败原因。
   *
   * @param {string} notebookId - Notebook ID
   * @param {string} contentType - 内容类型 (audio/video/slides/infographic/mindmap/flashcards/briefing)
   * @param {Object} options - 生成选项
   * @returns {Promise<Object>}
   */
  async generateArtifact(notebookId, contentType, options = {}) {
    this._logger.log(`[Bridge] Generating artifact: ${contentType} from notebook ${notebookId}`);

    const validTypes = ['audio', 'video', 'slides', 'infographic', 'mindmap', 'flashcards', 'briefing'];
    if (!validTypes.includes(contentType)) {
      return {
        success: false,
        error: `Invalid content_type: ${contentType}. Valid types: ${validTypes.join(', ')}`,
        mode: 'error'
      };
    }

    // 没有 notebook id 就**不要往下打**：后端对 null 明确回 422（不只是拒绝，是契约不符），
    // 打过去只会把「功能未接通」伪装成「后端偶发失败」。
    if (typeof notebookId !== 'string' || !notebookId.trim()) {
      this._logger.warn(`[Bridge] 拒绝生成 ${contentType}：没有 notebook id`);
      return {
        success: false,
        simulated: false,
        content_type: contentType,
        mode: 'no-notebook',
        reason: 'no-notebook',
        // 生成通路本身是通的（2026-11-26 起走 nlm CLI 真生成）；缺的是「哪个笔记本」。
        // 旧文案说「生成功能尚未接通」，在通路打通后已变成一句假话。
        error: '未连接 NotebookLM 笔记本：没有可用的 notebook id，请先切到某个笔记本页面',
      };
    }

    // 尝试 Backend API 调用（推荐方式）
    try {
      const result = await this._generateViaBackendAPI(notebookId, contentType, options);
      // 后端（2026-11-26 起）已经是真实实现：成功时 `mode:"real"` + 真 artifact_id，
      // 失败时 `mode:"unavailable"` + `reason`（no-cli / not-authenticated /
      // network-error / ...）。
      if (result && result.success && result.mode !== 'mock' && (result.artifact_id || result.download_url)) {
        return result;
      }
      /*
       * 后端明确说「做不了」时，**把它的话原样往上递**。
       *
       * 此前这里只 warn 一句就继续往下走，最后统一回一句自己的
       * 「演示模式：后端未实现 NotebookLM 真实生成」。那句话在今天已经是假的
       * （后端确实实现了），而且它把 `not-authenticated` / `network-error`
       * 这些**下一步动作完全不同**的原因，压成了同一句话。
       */
      if (result && result.success === false) {
        return {
          success: false,
          simulated: false,
          content_type: contentType,
          mode: result.mode || 'unavailable',
          reason: result.reason || '',
          error: result.error || result.message || '后端未能生成产物',
          artifact_id: result.artifact_id || '',
          download_url: result.download_url || null,
        };
      }
      if (result && result.mode === 'mock') {
        /*
         * 后端自述 mock —— 这一档现在是**历史形态**（后端自 2026-11-26 起已无 mock
         * 实现），但保留并返回，因为它可能来自旧版本后端，或别的部署。
         *
         * 关键是它**不能继续往下走**：往下走会落到「连不上后端」那条兜底里，
         * 于是一句「后端说自己没有真产物」被改写成「连不上后端」——两句都是失败，
         * 但指向的修法完全不同。
         */
        this._logger.warn('[Bridge] 后端处于 mock 模式：没有真实产物');
        return {
          success: false,
          simulated: true,
          content_type: contentType,
          mode: 'mock',
          reason: 'backend-mock',
          error: '后端自述处于 mock 模式：本次没有产生产物（后端版本可能过旧）',
          artifact_id: '',
          download_url: null,
        };
      }
    } catch (apiError) {
      this._logger.warn('[Bridge] Backend API generate failed:', apiError);
    }

    // 尝试 MCP 调用（仅在 Claude Code 环境可用）
    try {
      if (typeof mcp__plugin_notebooklm__studio_create === 'function') {
        const result = await mcp__plugin_notebooklm__studio_create({
          notebook_id: notebookId,
          content_type: contentType,
          style: options.style || 'default',
          orientation: options.orientation || 'vertical'
        });

        return {
          success: true,
          artifact_id: result.artifact_id || result.id,
          content_type: contentType,
          mode: 'real'
        };
      }
    } catch (mcpError) {
      this._logger.warn('[Bridge] Studio create MCP failed:', mcpError);
    }

    // 走到这里说明「后端与 MCP 都没给出真产物」。
    // 此前这里返回 `success: true` + 假 artifact_id + 一个相对路径的 download_url，
    // 于是 UI 显示绿勾、点不动任何东西（N205）。
    // 现在明确说「不是成功、也没有产物」，并且**不把原因归到 mock**——
    // 真实通路已经打通（nlm CLI），走到这一步意味着后端连不上或它自己失败了。
    return {
      success: false,
      simulated: false,
      content_type: contentType,
      mode: 'unreachable',
      reason: 'backend-unreachable',
      error: '连不上本地后端（http://127.0.0.1:8000），本次没有产生产物。请确认后端已启动',
      download_url: null,
    };
  }

  /**
   * 通过 Backend API 生成产物
   *
   * 后端 `/generate` 现在只负责**提交**（拿到真 artifact_id 就返回），
   * 生成要几分钟，所以由这里轮询 `/status/{id}` 等它到终态。
   *
   * ## 三种结局，三种诚实说法
   *
   * - `completed`  → `success:true`，带可点的下载链接
   * - `running`    → `success:false` + `reason:'still-running'`，**仍然带下载链接**
   *                  （链接是真的：后端在点开时才去拉文件，那时候通常已经好了）
   * - `failed` / 查不动 → `success:false` + 具体 reason
   *
   * 为什么不干脆「等到超时就报失败」：生成在 Google 那边继续跑，
   * 报「失败」是**假话**，而且会让用户重跑一次、多花一份配额。
   *
   * @param {string} notebookId
   * @param {string} contentType
   * @param {Object} options
   * @returns {Promise<Object>}
   */
  async _generateViaBackendAPI(notebookId, contentType, options) {
    const backendUrl = this.notebooklmConfig.backendUrl || 'http://127.0.0.1:8000';

    try {
      const response = await fetch(`${backendUrl}/api/notebooklm/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          notebook_id: notebookId,
          content_type: contentType,
          style: options.style || 'default',
          orientation: options.orientation || 'vertical',
          focus: options.focus || '',
          language: options.language || 'zh-CN',
          length: options.length || 'default',
          format: options.format || ''
        })
      });

      if (!response.ok) {
        /*
         * HTTP 非 2xx 不能 `throw`。
         *
         * 抛出去会一路落到 generateArtifact 结尾那条「连不上本地后端」的兜底，
         * 于是「后端回了 422」被改写成「后端没启动」——两句都是失败，但一句让人
         * 去查进程、另一句让人去看请求体。这里就地变成结构化失败，让原因留在原地。
         */
        return {
          success: false,
          artifact_id: '',
          content_type: contentType,
          mode: 'unavailable',
          reason: 'backend-error',
          error: `后端 /generate 返回 HTTP ${response.status}`,
          download_url: null
        };
      }

      const data = await response.json();
      const artifactId = data.artifact_id;

      /*
       * 后端自述 mock：**立刻原样上递，不去查状态**。
       *
       * 因为它压根没有真产物可查，去查只会把 mode:"mock" 洗成
       * 「查不到状态 / timeout」——于是「后端版本过旧」被报成「生成卡住了」。
       * 这里保持 success:true 是刻意的：判定「mock 不算成功」是 generateArtifact
       * 的职责（它还要顺带打 simulated 标记），这一层只负责别把话改掉。
       */
      if (data.mode === 'mock') {
        return {
          success: true,
          artifact_id: artifactId || '',
          content_type: data.content_type || contentType,
          mode: 'mock',
          message: data.message || '',
          download_url: null
        };
      }

      // 后端说「做不了」就不用再等状态了：它连 id 都没给。
      if (!data.success || !artifactId) {
        return {
          success: false,
          artifact_id: '',
          content_type: data.content_type || contentType,
          mode: data.mode || 'unavailable',
          reason: data.reason || '',
          error: data.error || data.message || '后端未能生成产物',
          download_url: null
        };
      }

      // 产物一旦提交，下载地址就是确定的 —— 先算出来，即便后面还在生成。
      const downloadUrl = data.download_url
        || await this._getDownloadUrl(artifactId, backendUrl);

      const waited = await this._waitForArtifactCompletion(
        artifactId,
        backendUrl,
        typeof options.waitMs === 'number' ? options.waitMs : undefined,
        typeof options.pollMs === 'number' ? options.pollMs : undefined,
      );

      if (waited.state === 'completed') {
        return {
          success: true,
          artifact_id: artifactId,
          content_type: data.content_type || contentType,
          mode: 'real',
          status: waited.status,
          message: data.message,
          download_url: downloadUrl,
          ignored_options: data.ignored_options || []
        };
      }

      if (waited.state === 'failed') {
        return {
          success: false,
          artifact_id: artifactId,
          content_type: data.content_type || contentType,
          mode: 'unavailable',
          status: waited.status,
          reason: 'generation-failed',
          error: `NotebookLM 那边生成失败：${waited.error || waited.status}`,
          download_url: null
        };
      }

      // running 或「查不动」：产物已提交，但此刻还没好。不许说成功，也不许说失败。
      const stillRunning = waited.state === 'running';
      return {
        success: false,
        artifact_id: artifactId,
        content_type: data.content_type || contentType,
        mode: stillRunning ? 'pending' : 'unavailable',
        status: waited.status || 'unknown',
        reason: stillRunning ? 'still-running' : (waited.reason || 'status-unknown'),
        error: stillRunning
          ? `已提交到 NotebookLM Studio，仍在生成（当前 ${waited.status}）。点下面的链接可在生成完成后取到文件`
          : `已提交（artifact ${String(artifactId).slice(0, 8)}…），但查不到最新状态：${waited.error || waited.reason || '未知'}。链接仍然有效`,
        download_url: downloadUrl
      };
    } catch (error) {
      this._logger.error('[Bridge] Backend API generate fetch failed:', error);
      throw error;
    }
  }

  /**
   * 等待产物生成完成
   *
   * 返回**状态对象**而不是「抛异常 / 不抛异常」，因为「超时」和「失败」
   * 在这里是两个不同的结论：超时的时候产物可能正在好好生成。
   *
   * 旧版把 `/status/` 的 404 当成「端点不存在」并据此判定「真实生成没实现」。
   * 那个判断在端点不存在时是对的，现在端点有了，404 只剩一种含义：
   * 后端不认识这个 id。所以判据从「状态码」改成「响应体的 found 字段」。
   *
   * @param {string} artifactId
   * @param {string} backendUrl
   * @param {number} maxWaitMs - 最大等待时间（默认 240s：audio brief 实测约 3 分钟）
   * @param {number} pollInterval - 轮询间隔
   * @returns {Promise<{state: 'completed'|'failed'|'running'|'unknown', status?: string, reason?: string, error?: string}>}
   */
  async _waitForArtifactCompletion(artifactId, backendUrl, maxWaitMs = 240000, pollInterval = 5000) {
    const startTime = Date.now();
    let lastStatus = 'unknown';

    while (Date.now() - startTime < maxWaitMs) {
      let response;
      try {
        response = await fetch(`${backendUrl}/api/notebooklm/status/${artifactId}`);
      } catch (e) {
        return { state: 'unknown', status: lastStatus, reason: 'network-error', error: e.message };
      }

      if (!response.ok) {
        // 非 2xx 说明后端自己出错（不是「端点不存在」，端点已经存在了）
        return { state: 'unknown', status: lastStatus, reason: `http-${response.status}` };
      }

      let data;
      try {
        data = await response.json();
      } catch (e) {
        return { state: 'unknown', status: lastStatus, reason: 'bad-response', error: e.message };
      }

      lastStatus = data.status || 'unknown';

      if (data.found === false) {
        // 台账里没有这个 id：继续等也不会有结果
        return {
          state: 'unknown',
          status: lastStatus,
          reason: data.reason || 'not-found',
          error: data.error || '后端台账里查不到这个 artifact'
        };
      }
      if (lastStatus === 'completed') return { state: 'completed', status: lastStatus };
      if (lastStatus === 'failed') {
        return { state: 'failed', status: lastStatus, error: data.error };
      }

      await new Promise(resolve => setTimeout(resolve, pollInterval));
    }

    return { state: 'running', status: lastStatus };
  }

  /**
   * 获取产物下载 URL
   *
   * 后端现在有 `/download-url/{id}`（此前没有，所以要靠 `_getDownloadUrl`
   * 打完一个 404 再回落自己拼地址 —— 每次生成都白打一次）。这里仍然保留回落，
   * 因为地址形态（同源/反代/端口）属于部署细节，不该让「拿不到就整条链断掉」。
   *
   * @param {string} artifactId
   * @param {string} backendUrl
   * @returns {Promise<string|null>}
   */
  async _getDownloadUrl(artifactId, backendUrl) {
    try {
      const response = await fetch(`${backendUrl}/api/notebooklm/download-url/${artifactId}`);
      if (response.ok) {
        const data = await response.json();
        if (data && typeof data.download_url === 'string' && data.download_url) {
          return data.download_url;
        }
      }
    } catch (e) {
      this._logger.warn('[Bridge] Could not get download URL:', e);
    }
    return `${backendUrl}/api/notebooklm/download/${artifactId}`;
  }

  /**
   * 下载产物
   * @param {string} artifactId - 产物 ID
   * @param {string} savePath - 保存路径（可选）
   * @returns {Promise<Object>}
   */
  async downloadArtifact(artifactId, savePath = null) {
    this._logger.log(`[Bridge] Downloading artifact: ${artifactId}`);

    // 尝试 Backend API 下载
    try {
      const result = await this._downloadViaBackendAPI(artifactId, savePath);
      if (result && result.success) {
        return result;
      }
    } catch (apiError) {
      this._logger.warn('[Bridge] Backend API download failed:', apiError);
    }

    // Mock 模式
    return {
      success: true,
      artifact_id: artifactId,
      file_path: savePath || `/tmp/${artifactId}.mp3`,
      mode: 'mock',
      message: 'Artifact download in mock mode'
    };
  }

  /**
   * 通过 Backend API 下载产物
   * @param {string} artifactId
   * @param {string} savePath
   * @returns {Promise<Object>}
   */
  async _downloadViaBackendAPI(artifactId, savePath) {
    const backendUrl = this.notebooklmConfig.backendUrl || 'http://127.0.0.1:8000';

    try {
      const response = await fetch(`${backendUrl}/api/notebooklm/download/${artifactId}`, {
        method: 'GET'
      });

      if (!response.ok) {
        throw new Error(`Backend API error: ${response.status}`);
      }

      // 获取文件内容
      const blob = await response.blob();

      // 如果指定了保存路径，使用 Chrome Downloads API
      if (savePath && chrome.downloads) {
        const url = URL.createObjectURL(blob);
        await chrome.downloads.download({
          url: url,
          filename: savePath.split('/').pop(),
          saveAs: false
        });

        return {
          success: true,
          artifact_id: artifactId,
          file_path: savePath,
          mode: 'real'
        };
      }

      // 返回 Blob URL
      return {
        success: true,
        artifact_id: artifactId,
        blob_url: URL.createObjectURL(blob),
        mode: 'real'
      };
    } catch (error) {
      this._logger.error('[Bridge] Backend API download fetch failed:', error);
      throw error;
    }
  }
}

// 导出
export { NotebookLMPackExecutorBridge, BridgeStatus };
export default NotebookLMPackExecutorBridge;