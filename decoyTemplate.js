"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DECOY_SOURCE = void 0;
// 伪装文件内容：一个典型 Cocos Creator 组件文件，正文区域嵌在类成员之间。
// 内容足够长以便滚动，风格贴近真实业务代码以完成伪装。
exports.DECOY_SOURCE = `import { _decorator, Component, Node, RichText, Label } from "cc";

const { ccclass, property } = _decorator;

/**
 * 主线任务条目：展示任务标题、描述与奖励，点击后打开详情面板。
 * 挂载在任务列表预制体根节点上，由 UIMainTask 统一实例化。
 */
@ccclass("UIMainTaskItem")
export class UIMainTaskItem extends Component {
    /** 当前实例引用（组件挂载在预制体上，无代码引用；供引导等外部隐藏）。 */
    public static ins: UIMainTaskItem | null = null;

    /** 奖励 (CurrencyItem) */
    @property(Node)
    private ndItemAward: Node = null;

    /** 任务描述(富文本) */
    @property(RichText)
    private ndRichDesc: RichText = null;

    /** 任务计数 */
    @property(Label)
    private lbCount: Label = null;

    /** 分页内容锚点（阅读器维护区，请勿手动编辑） */
    // [reader:begin]
    // （阅读内容区，由阅读器自动维护，请勿手动编辑）
    // [reader:end]

    /** 节点收集（供外部调取子节点）。 */
    public gather(): void {
        // 收集完成后由父组件统一接管点击事件。
        this.node.targetOff(this);
    }

    /** 刷新计数角标显示。 */
    private refreshCount(count: number): void {
        if (count <= 0) {
            this.lbCount.node.active = false;
            return;
        }
        this.lbCount.string = String(count);
    }

    /** 释放事件绑定，避免重复注册。 */
    protected onDestroy(): void {
        this.node.targetOff(this);
        UIMainTaskItem.ins = null;
    }
}
`;
