# -*- coding: utf-8 -*-
"""
烟草招聘历年真题 Word 文档全量解析与题库构建脚本。

功能说明：
1. 递归扫描源目录中的所有 .docx 文档（自动忽略 desktop.ini 等非 Word 文件）。
2. 从 OOXML 底层解析每个段落的文本与 <w:br/> 软换行，以及嵌入的图片（a:blip），
   通过文件头魔数识别有效图片并按 SHA-1 去重保存至 data/images/，自动跳过 0 字节无效图片。
3. 使用上下文感知的状态机 + 前瞻校验解析大题章节、共享材料、单选、多选、判断、材料分析小题与主观论述题，
   避免将解析正文中的数字编号误判为新题目。
4. 提取试卷元信息（年份、地区/省份、单位类别、岗别），生成：
   - data/papers/<paper_id>.json（全部 216 份独立试卷）
   - data/index.json（轻量索引与筛选项）
   - data/bank_<type>.json（按题型分片的去重题库，含来源试卷溯源）
   - data/parse_report.json（完整质检报告）
"""

import collections
import hashlib
import json
import os
import re
import shutil
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

# 源文档根目录（包含所有 Word 真题）
SOURCE_ROOT = Path(
    r"c:\Users\35306\Desktop\烟草\【3】烟草招聘考试备考资料-历年真题相关资料（word版）"
)
# 输出项目根目录
PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "data"
PAPERS_DIR = DATA_DIR / "papers"
IMAGES_DIR = DATA_DIR / "images"

# OOXML 命名空间定义
NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
}

# 中国烟草常见省市/地区识别词表（按匹配优先级排列）
REGION_KEYWORDS = [
    "云南中烟", "云南", "贵州中烟", "贵州", "四川中烟", "四川", "湖南中烟", "湖南",
    "湖北中烟", "湖北", "河南中烟", "河南", "河北中烟", "河北", "广东中烟", "广东",
    "广西中烟", "广西", "浙江中烟", "浙江", "江苏中烟", "江苏", "江西中烟", "江西",
    "山东中烟", "山东", "福建中烟", "福建", "陕西中烟", "陕西", "重庆中烟", "重庆",
    "吉林", "辽宁", "黑龙江", "上海", "天津", "深圳", "宁夏", "海南", "内蒙古",
    "新疆", "甘肃", "西藏", "青海", "秦皇岛", "许昌", "昆明", "珠海", "红塔", "全国",
]

# 章节题型识别正则
SECTION_RE = re.compile(r"^([一二三四五六七八九十]+)[、.．\s]\s*(.+)$")
# 选项识别正则（支持 A. / A、 / A． / A) / A） / （A） 以及同行多选项）
OPT_START_RE = re.compile(r"^[（(]?([A-F])[)）\.、．]\s*(.*)$")
INLINE_OPT_SPLIT_RE = re.compile(r"(?:^|\s+)([A-F])[.、．)）]\s*")
# 题号识别正则
TOP_Q_RE = re.compile(r"^(\d{1,3})[.、．]\s*(.*)$")
SUB_Q_RE = re.compile(r"^[（(](\d{1,2})[)）]\s*(.*)$")
# 答案行与解析行识别正则（注意：答案解析必须优先匹配或排除在答案行之外）
ANS_LINE_RE = re.compile(
    r"^(?:【\s*答案\s*】|参考答案|正确答案|答案(?!解析))\s*[:：]?\s*(.*)$"
)
ANALYSIS_LINE_RE = re.compile(
    r"^(?:【\s*解析\s*】|【\s*答案解析\s*】|答案解析|参考解析|解析|思路)\s*[:：]?\s*(.*)$"
)
# 从解析文本末尾或正文兜底提取客观题答案
ANALYSIS_EXTRACT_RE = re.compile(
    r"(?:故\s*正确\s*答案\s*为|正确\s*答案\s*[为是：:]|故\s*本题\s*选|本题\s*正确\s*答案\s*[为是]|答案\s*选|所以\s*选|故\s*选)\s*([A-F](?:\s*[,，、和与]?\s*[A-F])*|正确|错误|对|错|√|×)"
)


def detect_image_ext(raw_bytes: bytes) -> str | None:
    """通过文件头魔数检测图片格式，无效或 0 字节返回 None。"""
    if not raw_bytes or len(raw_bytes) < 8:
        return None
    if raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if raw_bytes.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if raw_bytes.startswith((b"GIF87a", b"GIF89a")):
        return ".gif"
    if raw_bytes.startswith(b"RIFF") and raw_bytes[8:12] == b"WEBP":
        return ".webp"
    if raw_bytes.startswith(b"BM"):
        return ".bmp"
    if raw_bytes.startswith(b"<svg") or raw_bytes.startswith(b"<?xml"):
        return ".svg"
    return None


def extract_docx_lines(docx_path: Path, image_stats: dict) -> list[dict]:
    """
    底层解析 .docx 的 document.xml 与关系表，将每个段落按 <w:br/> / 换行符
    拆分为有序逻辑行，每行格式为 {"text": str, "images": [str]}。
    """
    lines: list[dict] = []
    with zipfile.ZipFile(docx_path, "r") as zf:
        # 解析 word/_rels/document.xml.rels 获取 rId -> media target 映射
        rid_to_target: dict[str, str] = {}
        rels_path = "word/_rels/document.xml.rels"
        if rels_path in zf.namelist():
            rels_root = ET.fromstring(zf.read(rels_path))
            for rel in rels_root:
                rid = rel.attrib.get("Id", "")
                target = rel.attrib.get("Target", "")
                if rid and target:
                    # 处理相对路径（如 media/image1.png 或 /word/media/image1.png）
                    norm = target.lstrip("/")
                    if not norm.startswith("word/"):
                        norm = f"word/{norm}"
                    rid_to_target[rid] = norm

        # 提取并去重保存当前文档有效图片
        target_to_saved: dict[str, str] = {}
        for target in set(rid_to_target.values()):
            if target not in zf.namelist():
                continue
            raw = zf.read(target)
            image_stats["total_refs"] += 1
            ext = detect_image_ext(raw)
            if not ext:
                image_stats["skipped_empty_or_invalid"] += 1
                continue
            sha1 = hashlib.sha1(raw).hexdigest()[:16]
            filename = f"{sha1}{ext}"
            out_path = IMAGES_DIR / filename
            if not out_path.exists():
                out_path.write_bytes(raw)
                image_stats["unique_saved"] += 1
            target_to_saved[target] = f"data/images/{filename}"

        # 解析正文段落
        doc_root = ET.fromstring(zf.read("word/document.xml"))
        body = doc_root.find("w:body", NS)
        if body is None:
            return lines

        for elem in body:
            tag = elem.tag.split("}")[-1]
            if tag == "p":
                lines.extend(_parse_paragraph_element(elem, rid_to_target, target_to_saved))
            elif tag == "tbl":
                # 兜底：若未来存在表格，提取单元格内段落
                for p in elem.findall(".//w:p", NS):
                    lines.extend(_parse_paragraph_element(p, rid_to_target, target_to_saved))

    return _merge_split_markers(lines)


def _parse_paragraph_element(
    p_elem: ET.Element, rid_to_target: dict[str, str], target_to_saved: dict[str, str]
) -> list[dict]:
    """将单个 <w:p> 元素按软换行 <w:br/> 拆分为逻辑行并关联图片。"""
    chunks: list[dict] = [{"text": "", "images": []}]
    # 遍历段落内所有子节点，保持文本与换行/图片的顺序
    for node in p_elem.iter():
        local = node.tag.split("}")[-1]
        if local == "t":
            if node.text:
                parts = node.text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
                chunks[-1]["text"] += parts[0]
                for extra in parts[1:]:
                    chunks.append({"text": extra, "images": []})
        elif local == "tab":
            chunks[-1]["text"] += " "
        elif local in ("br", "cr"):
            chunks.append({"text": "", "images": []})
        elif local == "blip":
            rid = node.attrib.get(f"{{{NS['r']}}}embed") or node.attrib.get(
                f"{{{NS['r']}}}link"
            )
            if rid and rid in rid_to_target:
                saved = target_to_saved.get(rid_to_target[rid])
                if saved and saved not in chunks[-1]["images"]:
                    chunks[-1]["images"].append(saved)

    result: list[dict] = []
    for ch in chunks:
        txt = ch["text"].replace("\u00a0", " ").strip()
        imgs = ch["images"]
        if txt or imgs:
            result.append({"text": txt, "images": imgs})
    return result


def _merge_split_markers(lines: list[dict]) -> list[dict]:
    """
    合并被 Word 拆成多行的编号或标记：
    1. 如 '（' + '1' + '）' -> '（1）'
    2. 如孤立图片行挂靠到前一行或后一行（若无文字题干则保留在当前行）
    """
    merged: list[dict] = []
    i = 0
    n = len(lines)
    while i < n:
        cur = lines[i]
        # 处理 '（' '1' '）' 被拆成三行的情况
        if (
            i + 2 < n
            and cur["text"] in ("（", "(")
            and not cur["images"]
            and re.fullmatch(r"\d{1,2}", lines[i + 1]["text"])
            and not lines[i + 1]["images"]
            and lines[i + 2]["text"] in ("）", ")")
            and not lines[i + 2]["images"]
        ):
            merged.append({"text": f"（{lines[i + 1]['text']}）", "images": []})
            i += 3
            continue

        # 处理 '（1）' 单独占一行且紧跟着无编号题干行的情况，合并到下一行
        if (
            re.fullmatch(r"[（(]\d{1,2}[)）]", cur["text"])
            and not cur["images"]
            and i + 1 < n
            and not OPT_START_RE.match(lines[i + 1]["text"])
            and not ANS_LINE_RE.match(lines[i + 1]["text"])
            and not ANALYSIS_LINE_RE.match(lines[i + 1]["text"])
        ):
            nxt = lines[i + 1]
            merged.append(
                {
                    "text": f"{cur['text']}{nxt['text']}",
                    "images": list(nxt["images"]),
                }
            )
            i += 2
            continue

        # 处理孤立的 '9.' / '10.' 后紧跟 '（2）...' 的情况（如湖北法律岗）
        if (
            re.fullmatch(r"\d{1,3}[.、．]?", cur["text"])
            and not cur["images"]
            and i + 1 < n
            and not ANS_LINE_RE.match(lines[i + 1]["text"])
            and not ANALYSIS_LINE_RE.match(lines[i + 1]["text"])
        ):
            nxt = lines[i + 1]
            sep = "" if cur["text"].endswith((".", "、", "．")) else "."
            merged.append(
                {
                    "text": f"{cur['text']}{sep}{nxt['text']}",
                    "images": list(nxt["images"]),
                }
            )
            i += 2
            continue

        merged.append(cur)
        i += 1
    return merged


def classify_section(title: str) -> str:
    """根据大题标题判断当前章节默认题型。"""
    t = title.strip()
    if any(k in t for k in ("单选", "单项选择", "单项选项")):
        return "single"
    if any(k in t for k in ("多选", "多项选择")):
        return "multi"
    if "判断" in t:
        return "judge"
    if any(k in t for k in ("材料", "共享题干", "综合分析", "案例分析")):
        return "material"
    if any(k in t for k in ("论述", "简答", "写作", "申论", "面试", "作文", "问答题", "其他")):
        return "subjective"
    return "unknown"


def normalize_answer_tokens(raw_ans: str, q_type_hint: str) -> list[str]:
    """将原始答案文本规范化为选项键列表（如 ['A'], ['A','C']）。"""
    s = raw_ans.strip()
    if not s:
        return []
    # 判断题符号映射
    if s in ("对", "正确", "√", "T", "t", "true", "True", "TRUE", "YES", "是"):
        return ["A"]
    if s in ("错", "错误", "×", "X", "x", "F", "f", "false", "False", "FALSE", "NO", "否"):
        return ["B"]

    # 处理如 "A,B,C" / "ABCD" / "A B D" / "A、C"
    cleaned = re.sub(r"[^A-Fa-f]", "", s).upper()
    if cleaned and len(cleaned) <= 6:
        # 去重并保序
        seen = []
        for ch in cleaned:
            if ch not in seen:
                seen.append(ch)
        return seen
    return []


def split_ans_and_analysis(text: str) -> tuple[str, str | None]:
    """处理 '答案：A 解析：...' 或 '答案：解析：...' 粘连在同一行的情况。"""
    m = re.search(r"(?:【\s*解析\s*】|参考解析|解析)\s*[:：]\s*(.*)$", text)
    if m:
        ans_part = text[: m.start()].strip()
        ana_part = m.group(1).strip()
        return ans_part, ana_part
    return text.strip(), None


def parse_paper_metadata(file_path: Path) -> dict:
    """从文件名提取年份、省份/地区、单位类别、纯净标题。"""
    stem = file_path.stem
    title = re.sub(r"^new", "", stem)
    title = re.sub(r"^【\d+】", "", title)
    title = re.sub(r"\(\d+\)$", "", title).strip()

    year_m = re.search(r"(20\d{2})", title)
    year = int(year_m.group(1)) if year_m else None

    region = "综合/全国"
    for kw in REGION_KEYWORDS:
        if kw in title:
            # 规范省市名称（去掉“中烟”后缀归入省份便于按省筛，同时保留中烟作为单位类别）
            region = kw.replace("中烟", "") if kw != "红塔" else "云南/辽宁"
            break

    if "中烟" in title or "烟草工业" in title or "卷烟" in title or "醋酸纤维" in title or "烟草机械" in title or "红塔" in title:
        org_type = "中烟工业/直属"
    elif "模拟" in title:
        org_type = "全真模拟"
    elif "申论" in title or "面试" in title:
        org_type = "申论/面试"
    else:
        org_type = "省烟草专卖局"

    paper_id = hashlib.md5(file_path.name.encode("utf-8")).hexdigest()[:12]
    return {
        "id": paper_id,
        "title": title,
        "rawFile": file_path.name,
        "year": year,
        "region": region,
        "orgType": org_type,
    }


def is_section_header(text: str) -> tuple[bool, str, str]:
    """判定是否为大题章节标题行，返回 (是否章节, 节标题, 章节类型)。"""
    if len(text) > 45:
        return False, "", ""
    m = SECTION_RE.match(text)
    if not m:
        return False, "", ""
    sec_title = text.strip()
    sec_type = classify_section(sec_title)
    # 防止把解析里的“一、xxx”误当成大题标题，只有含明确题型或常见章节词时才切分
    if sec_type != "unknown" or any(
        w in sec_title for w in ("题", "要求", "部分", "测试", "常识", "推理", "理解")
    ):
        return True, sec_title, sec_type
    return False, "", ""


def looks_like_new_question(lines: list[dict], idx: int, state: str, last_q_num: int, sec_type: str) -> bool:
    """
    前瞻判断 lines[idx] 是否是一个新题目起始行（而非题干中或解析中的普通列表序号 1. 2.）。
    """
    txt = lines[idx]["text"]
    m_top = TOP_Q_RE.match(txt)
    m_sub = SUB_Q_RE.match(txt)

    if not m_top and not m_sub:
        return False

    # 如果当前尚未在任何题目的解析中，且是明确的主序号
    if state in ("IDLE", "IN_MATERIAL"):
        if m_top:
            return True
        if m_sub and state == "IN_MATERIAL":
            return True

    # 当处于 IN_ANALYSIS / IN_OPTIONS / IN_STEM 状态时，需要谨慎判断
    look_window = lines[idx + 1 : min(len(lines), idx + 14)]
    has_opt_soon = False
    has_ans_soon = False
    has_analysis_soon = False

    for j, nxt in enumerate(look_window):
        nt = nxt["text"]
        if is_section_header(nt)[0]:
            break
        if j > 0 and TOP_Q_RE.match(nt):
            # 还没见到答案/解析/选项就又出现数字编号，说明更可能是列表项或连环问
            if not has_opt_soon and not has_ans_soon and not has_analysis_soon:
                break
        if OPT_START_RE.match(nt):
            has_opt_soon = True
            break
        if ANS_LINE_RE.match(nt):
            has_ans_soon = True
            break
        if ANALYSIS_LINE_RE.match(nt):
            has_analysis_soon = True
            break

    if m_sub:
        # 子题号（1）（2）只有在随后出现选项/答案或当前就是材料题中且不是解析里的（1）（2）要点时才切分
        if has_opt_soon or has_ans_soon:
            return True
        if state != "IN_ANALYSIS" and has_analysis_soon:
            return True
        return False

    # m_top 匹配
    num = int(m_top.group(1))
    body = m_top.group(2).strip()

    # 如果紧跟着选项或答案行，100% 是新题
    if has_opt_soon or has_ans_soon:
        return True

    # 如果在材料题块中遇到 "2.材料..." 或 "2、从..." 且后面跟着小题，是新材料大题
    if sec_type == "material" or body.startswith(("材料", "阅读下列材料", "根据所给资料")):
        for nxt in look_window[:6]:
            if SUB_Q_RE.match(nxt["text"]):
                return True

    # 如果是主序号严格递增（last_q_num + 1），且后面很快出现独立“解析：”或题目自身是提问句/名词解释/材料
    if state == "IN_ANALYSIS":
        if has_analysis_soon and (num == last_q_num + 1 or num == 1):
            return True
        # 部分主观题最后几道题紧接“解析：”可能隔着多段材料
        if num == last_q_num + 1 and (
            body.startswith(("解释", "简述", "请", "如何", "谈谈", "结合", "材料", "描述", "为什么", "列举", "什么是"))
            or body.endswith(("？", "?", "）", ")"))
        ):
            return True
        return False

    return True


def looks_like_material_start(lines: list[dict], idx: int, sec_type: str) -> bool:
    """判断当前行是否是一个共享材料（资料分析/共享题干）的起点。"""
    txt = lines[idx]["text"]
    if txt.startswith(("材料：", "材料:", "阅读下列材料", "根据以下资料", "根据所给资料", "阅读材料")):
        # 往后找是否有（1）小题
        for nxt in lines[idx + 1 : min(len(lines), idx + 25)]:
            if SUB_Q_RE.match(nxt["text"]):
                return True
            if ANALYSIS_LINE_RE.match(nxt["text"]) or ANS_LINE_RE.match(nxt["text"]):
                return False
        return sec_type == "material"

    # 若当前处于材料章节，非子题且非选项/答案/解析的行视为新材料
    if sec_type == "material":
        if (
            not SUB_Q_RE.match(txt)
            and not OPT_START_RE.match(txt)
            and not ANS_LINE_RE.match(txt)
            and not ANALYSIS_LINE_RE.match(txt)
        ):
            # 确认往后存在子题（1）
            for nxt in lines[idx + 1 : min(len(lines), idx + 30)]:
                if SUB_Q_RE.match(nxt["text"]):
                    return True
    return False


def finalize_question(q: dict, default_sec_type: str, raw_file: str) -> dict | None:
    """对单题执行清洗、题型判定、兜底提取答案与主观题补全。"""
    if not q:
        return None
    stem = "\n".join(p for p in q["stem_parts"] if p).strip()
    if not stem and not q["stem_images"]:
        return None

    options = q["options"]
    analysis = "\n".join(p for p in q["analysis_parts"] if p).strip()
    raw_ans = q["raw_answer"].strip()

    # 若题干末尾或某选项被粘在同一行（极少数情况如 "2. ... A.xxx B.xxx"）尝试分离
    if not options and ("A." in stem or "A、" in stem):
        # 仅当同时包含 A. 和 B. 且不是单纯文字引述时切分
        m_ab = re.search(r"\s*([A-D])[.、．]\s*(.+?)\s*([B-D])[.、．]\s*(.+)", stem)
        if m_ab and m_ab.group(1) == "A" and m_ab.group(3) == "B":
            pass  # 保守处理，避免误伤正文中的 A. B.

    # 判断题检测与补全选项
    is_judge = (
        default_sec_type == "judge"
        or raw_ans in ("对", "错", "正确", "错误", "√", "×", "T", "F")
        or (
            len(options) == 2
            and any("正确" in o["text"] or "对" == o["text"] for o in options)
            and any("错误" in o["text"] or "错" == o["text"] for o in options)
        )
    )
    if is_judge and not options and raw_ans:
        options = [
            {"key": "A", "text": "正确", "images": []},
            {"key": "B", "text": "错误", "images": []},
        ]

    # 规范化答案
    ans_list = normalize_answer_tokens(raw_ans, default_sec_type)
    if not ans_list and options and analysis:
        m_ext = ANALYSIS_EXTRACT_RE.search(analysis)
        if m_ext:
            ans_list = normalize_answer_tokens(m_ext.group(1), default_sec_type)

    # 确定最终题型
    if not options and not ans_list:
        q_type = "subjective"
    elif is_judge:
        q_type = "judge"
    elif len(ans_list) > 1 or default_sec_type == "multi":
        q_type = "multi"
    elif q.get("materialId"):
        q_type = "material"
    else:
        q_type = "single"

    # 若题干以 "1. " 开头，保留原始显示题号，同时清洗多余前导空格
    return {
        "id": "",  # 稍后由所在试卷统一编号
        "num": q["num"],
        "originalNum": q["original_num"],
        "type": q_type,
        "sectionName": q["section_name"],
        "materialId": q.get("materialId"),
        "stem": stem,
        "stemImages": q["stem_images"],
        "options": options,
        "answer": ans_list,
        "rawAnswer": raw_ans,
        "analysis": analysis,
        "analysisImages": q["analysis_images"],
    }


def parse_docx_to_paper(docx_path: Path, image_stats: dict) -> dict:
    """将单份 .docx 文档完整解析为结构化试卷对象。"""
    meta = parse_paper_metadata(docx_path)
    lines = extract_docx_lines(docx_path, image_stats)

    materials: dict[str, dict] = {}
    questions: list[dict] = []

    sec_name = "综合试题"
    sec_type = "unknown"
    state = "IDLE"  # IDLE | IN_MATERIAL | IN_STEM | IN_OPTIONS | IN_ANALYSIS
    cur_mat: dict | None = None
    cur_q: dict | None = None
    last_q_num = 0
    mat_counter = 0

    def flush_question():
        nonlocal cur_q
        if cur_q is not None:
            fq = finalize_question(cur_q, sec_type, docx_path.name)
            if fq is not None:
                fq["num"] = len(questions) + 1
                fq["id"] = f"{meta['id']}_q{fq['num']}"
                questions.append(fq)
            cur_q = None

    def flush_material():
        nonlocal cur_mat
        if cur_mat is not None:
            cur_mat["text"] = "\n".join(p for p in cur_mat["text_parts"] if p).strip()
            del cur_mat["text_parts"]
            materials[cur_mat["id"]] = cur_mat
            cur_mat = None

    def start_new_question(original_num: str, stem_text: str, stem_imgs: list[str], mat_id: str | None):
        nonlocal cur_q, state
        flush_question()
        cur_q = {
            "num": 0,
            "original_num": original_num,
            "section_name": sec_name,
            "materialId": mat_id,
            "stem_parts": [stem_text] if stem_text else [],
            "stem_images": list(stem_imgs),
            "options": [],
            "raw_answer": "",
            "analysis_parts": [],
            "analysis_images": [],
        }
        state = "IN_STEM"

    idx = 0
    total = len(lines)
    while idx < total:
        line = lines[idx]
        txt = line["text"]
        imgs = line["images"]

        # 1. 大题章节标题检查
        is_sec, new_sec_name, new_sec_type = is_section_header(txt)
        if is_sec:
            flush_question()
            flush_material()
            sec_name = new_sec_name
            sec_type = new_sec_type
            state = "IDLE"
            idx += 1
            continue

        # 2. 解析行检查（优先于答案行，防止“答案解析：”误入答案分支）
        m_ana = ANALYSIS_LINE_RE.match(txt) if cur_q is not None else None
        if m_ana and state != "IN_MATERIAL":
            ana_text = m_ana.group(1).strip()
            if ana_text:
                cur_q["analysis_parts"].append(ana_text)
            cur_q["analysis_images"].extend(imgs)
            state = "IN_ANALYSIS"
            idx += 1
            continue

        # 3. 答案行检查（必须已经进入某道题）
        m_ans = ANS_LINE_RE.match(txt) if cur_q is not None else None
        if m_ans:
            ans_body, inline_ana = split_ans_and_analysis(m_ans.group(1))
            cur_q["raw_answer"] = ans_body
            if inline_ana is not None:
                if inline_ana:
                    cur_q["analysis_parts"].append(inline_ana)
                cur_q["analysis_images"].extend(imgs)
                state = "IN_ANALYSIS"
            else:
                state = "IN_ANALYSIS"
            idx += 1
            continue

        # 4. 共享材料起点检查
        if state in ("IDLE", "IN_ANALYSIS") and looks_like_material_start(lines, idx, sec_type):
            flush_question()
            flush_material()
            mat_counter += 1
            mat_id = f"{meta['id']}_m{mat_counter}"
            # 去掉顶部的 "1." 如果材料以 "1.材料..." 开头
            clean_txt = re.sub(r"^\d+[.、．]\s*", "", txt)
            cur_mat = {
                "id": mat_id,
                "title": f"资料{mat_counter}",
                "text_parts": [clean_txt] if clean_txt else [],
                "images": list(imgs),
            }
            state = "IN_MATERIAL"
            idx += 1
            continue

        # 5. 若当前处于收集材料状态
        if state == "IN_MATERIAL":
            m_sub = SUB_Q_RE.match(txt)
            if m_sub:
                flush_material()
                active_mat_id = f"{meta['id']}_m{mat_counter}"
                start_new_question(f"({m_sub.group(1)})", m_sub.group(2).strip(), imgs, active_mat_id)
                idx += 1
                continue
            # 结束材料提示句，例如 "根据所给资料，回答下列问题。"
            if txt in ("根据所给资料，回答下列问题。", "根据上述材料，回答下列问题："):
                cur_mat["text_parts"].append(txt)
                flush_material()
                state = "IDLE"
                idx += 1
                continue
            # 仍在材料内容中
            if txt:
                cur_mat["text_parts"].append(txt)
            cur_mat["images"].extend(imgs)
            idx += 1
            continue

        # 6. 选项行检查（处于题干或选项状态）
        if cur_q is not None and state in ("IN_STEM", "IN_OPTIONS"):
            m_opt = OPT_START_RE.match(txt)
            if m_opt:
                opt_key = m_opt.group(1).upper()
                opt_text = m_opt.group(2).strip()
                # 检查是否同行内包含多个选项，如 "A.xxx B.yyy"
                inline_matches = list(INLINE_OPT_SPLIT_RE.finditer(txt))
                if len(inline_matches) >= 2 and inline_matches[0].group(1) == opt_key:
                    for k_i, mm in enumerate(inline_matches):
                        k = mm.group(1).upper()
                        start = mm.end()
                        end = inline_matches[k_i + 1].start() if k_i + 1 < len(inline_matches) else len(txt)
                        val = txt[start:end].strip()
                        cur_q["options"].append(
                            {
                                "key": k,
                                "text": val,
                                "images": list(imgs) if k_i == 0 else [],
                            }
                        )
                else:
                    cur_q["options"].append({"key": opt_key, "text": opt_text, "images": list(imgs)})
                state = "IN_OPTIONS"
                idx += 1
                continue

        # 7. 新题开始检查（顶层数字题号或材料下子题号）
        if looks_like_new_question(lines, idx, state, last_q_num, sec_type):
            m_sub = SUB_Q_RE.match(txt)
            m_top = TOP_Q_RE.match(txt)
            if m_sub and cur_q is not None and cur_q.get("materialId"):
                start_new_question(
                    f"({m_sub.group(1)})", m_sub.group(2).strip(), imgs, cur_q["materialId"]
                )
                idx += 1
                continue
            elif m_sub and mat_counter > 0 and f"{meta['id']}_m{mat_counter}" in materials:
                start_new_question(
                    f"({m_sub.group(1)})",
                    m_sub.group(2).strip(),
                    imgs,
                    f"{meta['id']}_m{mat_counter}",
                )
                idx += 1
                continue
            elif m_top:
                q_num = int(m_top.group(1))
                last_q_num = q_num
                start_new_question(str(q_num), m_top.group(2).strip(), imgs, None)
                idx += 1
                continue

        # 8. 普通续行内容归属到当前状态的容器
        if cur_q is not None:
            if state == "IN_ANALYSIS":
                if txt:
                    cur_q["analysis_parts"].append(txt)
                cur_q["analysis_images"].extend(imgs)
            elif state == "IN_OPTIONS" and cur_q["options"]:
                if txt:
                    cur_q["options"][-1]["text"] = (
                        f"{cur_q['options'][-1]['text']} {txt}".strip()
                    )
                cur_q["options"][-1]["images"].extend(imgs)
            else:
                if txt:
                    cur_q["stem_parts"].append(txt)
                cur_q["stem_images"].extend(imgs)
        elif txt:
            # 极少数文档首行就是无编号问句，尝试作为第一道题起头
            if not questions and not is_sec:
                start_new_question("1", txt, imgs, None)
                last_q_num = 1

        idx += 1

    flush_question()
    flush_material()

    # 统计试卷维度计数
    type_counts = collections.Counter(q["type"] for q in questions)
    objective_count = sum(
        type_counts[t] for t in ("single", "multi", "judge", "material")
    )
    subjective_count = type_counts["subjective"]
    has_images = any(
        q["stemImages"]
        or q["analysisImages"]
        or any(o["images"] for o in q["options"])
        for q in questions
    ) or any(m["images"] for m in materials.values())

    missing_ans_ids = [
        q["id"]
        for q in questions
        if q["type"] in ("single", "multi", "judge", "material") and not q["answer"]
    ]

    paper_meta = {
        **meta,
        "questionCount": len(questions),
        "objectiveCount": objective_count,
        "subjectiveCount": subjective_count,
        "typeCounts": dict(type_counts),
        "hasImages": has_images,
        "missingAnswerCount": len(missing_ans_ids),
    }

    return {
        "meta": paper_meta,
        "materials": materials,
        "questions": questions,
        "_missing_ans_ids": missing_ans_ids,
    }


def make_dedup_key(q: dict, mat: dict | None) -> str:
    """生成题目内容归一化哈希键，用于专项刷题与全库搜题去重。"""
    norm_stem = re.sub(r"\s+", "", q["stem"])
    norm_opts = "|".join(re.sub(r"\s+", "", o["text"]) for o in q["options"])
    norm_mat = re.sub(r"\s+", "", mat["text"])[:120] if mat else ""
    img_sig = "|".join(q["stemImages"])
    raw = f"{q['type']}::{norm_mat}::{norm_stem}::{norm_opts}::{img_sig}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:14]


# 练习层的去重索引；保留原题号、原始分片和各来源卷，兼容笔记、错题及历史作答。
_WIDTH = {c: c - 0xfee0 for c in range(0xff01, 0xff5f)}
_WIDTH.update(str.maketrans('“”‘’', '""\'\''))


def practice_signature(q):
    def clean(value):
        # 不做 NFKC：保留上标、带圈序号、正负号、百分号及小数点等有意义的符号。
        return re.sub(r'\s+', '', (value or '').translate(_WIDTH))

    stem = clean(q['stem'])
    sensitive = re.search('标点|歧义|语病|断句|加点|符号使用|标注位置', stem)
    # 仅去掉题尾的提问标点和空位；句中的占位保留位置，标点考题不改原文。
    stem = re.sub(r'(?:\(_*\)|_{2,}|[。?!:;.,、])+$', '', stem)
    if not sensitive:
        stem = re.sub(r'^\.(?=[\u4e00-\u9fff]|(?:19|20)\d\d(?:年|~))', '', stem)
        stem = re.sub(r'\(_*\)|_{2,}', '()', stem)
        stem = re.sub(r'(?<=[\u4e00-\u9fff])[,](?=[\u4e00-\u9fff])', '', stem)
        stem = re.sub(r'(?<=\))\.(?=\(单选题\))|(?<=…)\.|(?<=】)。(?=下列)', '', stem)
    if not stem and not q.get('stemImages'):
        return ('unidentified', q['dedupId'])
    options = []
    answers = set(q.get('answer') or [])
    # 选项带答案标志一起排序；正确内容不同、答案缺失或图不同都不合并。
    ordered = sensitive or any(re.search(r'以上|上述|[A-H][、和及或与][A-H]|[A-H]项', o['text']) for o in q['options'])
    for o in q['options']:
        text = clean(o['text'])
        if not sensitive:
            text = text.rstrip('。')
        options.append((o['key'] if ordered else '', text, tuple(o.get('images') or []), o['key'] in answers))
    unknown = answers.difference(o['key'] for o in q['options'])
    return (q['type'], stem, tuple(q['stemImages']), tuple(sorted(options)), tuple(sorted(unknown)),
            json.dumps(q['material'], sort_keys=True, ensure_ascii=False))


def add_practice_groups(index, banks):
    aliases = {}
    counts = {}
    for kind, questions in banks.items():
        groups = {}
        for q in questions:
            primary = groups.setdefault(practice_signature(q), q['dedupId'])
            if primary != q['dedupId']:
                aliases[q['dedupId']] = primary
        counts[kind] = len(groups)
    index['questionAliases'] = aliases
    index['stats'].update(dedupTypeCounts=counts, dedupQuestionCount=sum(counts.values()))


def reindex_practice():
    """只生成练习索引，不重建或删除原始题库。"""
    target = DATA_DIR / 'index.json'
    index = json.loads(target.read_text(encoding='utf-8'))
    banks = {kind: json.loads((DATA_DIR / f'bank_{kind}.json').read_text(encoding='utf-8'))
             for kind in index['stats']['dedupTypeCounts']}
    add_practice_groups(index, banks)
    tmp = target.with_suffix('.json.tmp')
    tmp.write_text(json.dumps(index, ensure_ascii=False), encoding='utf-8')
    tmp.replace(target)
    print(index['stats']['dedupTypeCounts'], index['stats']['dedupQuestionCount'], len(index['questionAliases']))


def main():
    # 清理旧产物确保幂等
    if DATA_DIR.exists():
        shutil.rmtree(DATA_DIR)
    PAPERS_DIR.mkdir(parents=True, exist_ok=True)
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)

    # 收集所有 .docx 文件（忽略 ~$ 临时锁文件和 desktop.ini）
    docx_files = sorted(
        p
        for p in SOURCE_ROOT.rglob("*.docx")
        if not p.name.startswith("~$")
    )

    image_stats = {"total_refs": 0, "skipped_empty_or_invalid": 0, "unique_saved": 0}
    papers_index: list[dict] = []
    dedup_bank: dict[str, dict] = {}
    all_missing_ans: list[dict] = []
    zero_question_files: list[str] = []
    errors: list[dict] = []

    years_set: set[int] = set()
    regions_set: set[str] = set()
    org_types_set: set[str] = set()
    global_type_counts = collections.Counter()
    total_raw_questions = 0

    for fp in docx_files:
        try:
            paper = parse_docx_to_paper(fp, image_stats)
        except Exception as exc:
            errors.append({"file": fp.name, "error": str(exc)})
            continue

        meta = paper["meta"]
        if meta["questionCount"] == 0:
            zero_question_files.append(fp.name)

        if paper["_missing_ans_ids"]:
            all_missing_ans.append(
                {"file": fp.name, "paperId": meta["id"], "questionIds": paper["_missing_ans_ids"]}
            )

        # 写入单份试卷 JSON（不写内部调试字段）
        out_paper = {
            "meta": meta,
            "materials": paper["materials"],
            "questions": paper["questions"],
        }
        (PAPERS_DIR / f"{meta['id']}.json").write_text(
            json.dumps(out_paper, ensure_ascii=False), encoding="utf-8"
        )

        papers_index.append(meta)
        if meta["year"]:
            years_set.add(meta["year"])
        regions_set.add(meta["region"])
        org_types_set.add(meta["orgType"])

        total_raw_questions += meta["questionCount"]
        for t, c in meta["typeCounts"].items():
            global_type_counts[t] += c

        # 归并到去重题库
        for q in paper["questions"]:
            mat = paper["materials"].get(q["materialId"]) if q["materialId"] else None
            d_key = make_dedup_key(q, mat)
            if d_key not in dedup_bank:
                dedup_bank[d_key] = {
                    "dedupId": d_key,
                    "type": q["type"],
                    "sectionName": q["sectionName"],
                    "stem": q["stem"],
                    "stemImages": q["stemImages"],
                    "options": q["options"],
                    "answer": q["answer"],
                    "analysis": q["analysis"],
                    "analysisImages": q["analysisImages"],
                    "material": (
                        {"text": mat["text"], "images": mat["images"]} if mat else None
                    ),
                    "year": meta["year"],
                    "region": meta["region"],
                    "sources": [{"paperId": meta["id"], "title": meta["title"]}],
                }
            else:
                entry = dedup_bank[d_key]
                # 若新来源有更完整的答案或解析，择优保留
                if not entry["answer"] and q["answer"]:
                    entry["answer"] = q["answer"]
                if len(q["analysis"]) > len(entry["analysis"]):
                    entry["analysis"] = q["analysis"]
                if all(s["paperId"] != meta["id"] for s in entry["sources"]):
                    entry["sources"].append({"paperId": meta["id"], "title": meta["title"]})

    # 按题型分片输出去重题库，保证浏览器按需加载性能
    bank_by_type: dict[str, list[dict]] = collections.defaultdict(list)
    for item in dedup_bank.values():
        bank_by_type[item["type"]].append(item)

    bank_sizes = {}
    for q_type in ("single", "multi", "judge", "material", "subjective"):
        items = bank_by_type.get(q_type, [])
        out_file = DATA_DIR / f"bank_{q_type}.json"
        payload = json.dumps(items, ensure_ascii=False)
        out_file.write_text(payload, encoding="utf-8")
        bank_sizes[q_type] = {
            "count": len(items),
            "sizeKB": round(len(payload.encode("utf-8")) / 1024, 1),
        }

    # 排序试卷索引：年份倒序，标题正序
    papers_index.sort(key=lambda x: (-(x["year"] or 0), x["title"]))

    index_payload = {
        "generatedAt": "2026-12-01",
        "stats": {
            "paperCount": len(papers_index),
            "rawQuestionCount": total_raw_questions,
            "dedupQuestionCount": len(dedup_bank),
            "rawTypeCounts": dict(global_type_counts),
            "dedupTypeCounts": {k: v["count"] for k, v in bank_sizes.items()},
            "uniqueImages": image_stats["unique_saved"],
        },
        "filters": {
            "years": sorted(years_set, reverse=True),
            "regions": sorted(regions_set),
            "orgTypes": sorted(org_types_set),
        },
        "papers": papers_index,
    }
    add_practice_groups(index_payload, bank_by_type)
    (DATA_DIR / "index.json").write_text(
        json.dumps(index_payload, ensure_ascii=False), encoding="utf-8"
    )

    report = {
        "totalDocxFiles": len(docx_files),
        "parsedPapers": len(papers_index),
        "errorCount": len(errors),
        "errors": errors,
        "zeroQuestionCount": len(zero_question_files),
        "zeroQuestionFiles": zero_question_files,
        "totalRawQuestions": total_raw_questions,
        "totalDedupQuestions": index_payload["stats"]["dedupQuestionCount"],
        "rawTypeCounts": dict(global_type_counts),
        "bankShards": bank_sizes,
        "imageStats": image_stats,
        "missingAnswerPapersCount": len(all_missing_ans),
        "missingAnswerQuestionsTotal": sum(len(x["questionIds"]) for x in all_missing_ans),
        "missingAnswerSample": all_missing_ans[:30],
    }
    (DATA_DIR / "parse_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    print("=== BUILD BANK SUMMARY ===")
    print(json.dumps({k: v for k, v in report.items() if k != "missingAnswerSample"}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--reindex-practice", action="store_true", help="只重算练习去重索引")
    if parser.parse_args().reindex_practice:
        reindex_practice()
    else:
        main()
