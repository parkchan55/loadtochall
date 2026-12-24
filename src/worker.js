const NEXON_BASE = "https://open.api.nexon.com/maplestory/v1";

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, x-user-nexon-key"
    }
  });
}

async function fetchNexon(path, apiKey) {
  const res = await fetch(`${NEXON_BASE}${path}`, {
    headers: {
      "x-nxopen-api-key": apiKey,
      "Accept": "application/json"
    }
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  return { ok: res.ok, status: res.status, body };
}

function mapNexonError(status, body) {
  const code = body?.error?.name || "";
  if (code === "OPENAPI00004" || status === 400) {
    return { status: 404, message: "캐릭터를 찾을 수 없습니다. 닉네임 철자나 대소문자를 확인하거나, 최근 접속 이력이 있는지 확인해 주세요." };
  }
  if (code === "OPENAPI00005" || status === 403) {
    return { status: 403, message: "넥슨 Open API 키가 유효하지 않거나 만료되었습니다. Cloudflare 시크릿(NEXON_API_KEY)을 확인해 주세요." };
  }
  if (code === "OPENAPI00007" || status === 429) {
    return { status: 429, message: "일일 API 호출 한도를 초과했습니다. 잠시 후 다시 시도해 주세요." };
  }
  if (status === 503 || code === "OPENAPI00009") {
    return { status: 503, message: "넥슨 Open API 서버 점검 중이거나 데이터 갱신 중입니다. 잠시 후 다시 시도해 주세요." };
  }
  return {
    status: status || 500,
    message: body?.error?.message || "넥슨 API 조회 중 오류가 발생했습니다."
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      return jsonResponse({ ok: true }, 200);
    }

    // Health check: tells frontend whether server-side NEXON_API_KEY is active
    if (url.pathname === "/api/health") {
      return jsonResponse({
        ok: true,
        hasServerKey: Boolean(env.NEXON_API_KEY && env.NEXON_API_KEY.trim().length > 0),
        timestamp: new Date().toISOString()
      });
    }

    // Character lookup proxy: /api/character?name=닉네임
    if (url.pathname === "/api/character") {
      const name = (url.searchParams.get("name") || "").trim();
      const date = (url.searchParams.get("date") || "").trim();

      if (!name) {
        return jsonResponse({ error: "캐릭터 닉네임을 입력해 주세요." }, 400);
      }

      const userKey = (request.headers.get("x-user-nexon-key") || "").trim();
      const apiKey = (env.NEXON_API_KEY || "").trim() || userKey;

      if (!apiKey) {
        return jsonResponse({
          error: "서버에 NEXON_API_KEY가 아직 등록되지 않았습니다. Cloudflare 설정 > 변수 및 시크릿에 NEXON_API_KEY를 추가하거나, 상단 [API 설정]에서 개인 키를 입력해 주세요.",
          code: "MISSING_API_KEY"
        }, 503);
      }

      // 1. Resolve character_name -> ocid
      const idRes = await fetchNexon(`/id?character_name=${encodeURIComponent(name)}`, apiKey);
      if (!idRes.ok || !idRes.body?.ocid) {
        const mapped = mapNexonError(idRes.status, idRes.body);
        return jsonResponse({ error: mapped.message, detail: idRes.body }, mapped.status);
      }

      const ocid = idRes.body.ocid;
      const dateQuery = date ? `&date=${encodeURIComponent(date)}` : "";

      // 2. Parallel fetch character details (latest real-time data when date is omitted)
      const [basicRes, statRes, symbolRes, hexaRes, equipRes] = await Promise.all([
        fetchNexon(`/character/basic?ocid=${encodeURIComponent(ocid)}${dateQuery}`, apiKey),
        fetchNexon(`/character/stat?ocid=${encodeURIComponent(ocid)}${dateQuery}`, apiKey),
        fetchNexon(`/character/symbol-equipment?ocid=${encodeURIComponent(ocid)}${dateQuery}`, apiKey),
        fetchNexon(`/character/hexamatrix?ocid=${encodeURIComponent(ocid)}${dateQuery}`, apiKey),
        fetchNexon(`/character/item-equipment?ocid=${encodeURIComponent(ocid)}${dateQuery}`, apiKey)
      ]);

      if (!basicRes.ok) {
        const mapped = mapNexonError(basicRes.status, basicRes.body);
        return jsonResponse({ error: mapped.message, detail: basicRes.body }, mapped.status);
      }

      const basic = basicRes.body || {};
      const statList = statRes.ok ? (statRes.body?.final_stat || []) : [];
      const statMap = {};
      for (const s of statList) {
        if (s && s.stat_name) statMap[s.stat_name] = s.stat_value;
      }

      const symbols = symbolRes.ok ? (symbolRes.body?.symbol || []).map((sym) => ({
        name: sym.symbol_name,
        level: sym.symbol_level,
        force: sym.symbol_force,
        icon: sym.symbol_icon
      })) : [];

      const hexaCores = hexaRes.ok ? (hexaRes.body?.character_hexa_core_equipment || []).map((c) => ({
        name: c.hexa_core_name,
        level: c.hexa_core_level,
        type: c.hexa_core_type
      })) : [];

      const items = equipRes.ok ? (equipRes.body?.item_equipment || []).map((it) => ({
        slot: it.item_equipment_slot || it.item_equipment_part,
        part: it.item_equipment_part,
        name: it.item_name,
        icon: it.item_icon,
        starforce: Number(it.starforce || 0),
        potGrade: it.potential_option_grade || "",
        potOptions: [it.potential_option_1, it.potential_option_2, it.potential_option_3].filter(Boolean),
        addPotGrade: it.additional_potential_option_grade || "",
        addPotOptions: [it.additional_potential_option_1, it.additional_potential_option_2, it.additional_potential_option_3].filter(Boolean)
      })) : [];

      return jsonResponse({
        ok: true,
        fetchedAt: new Date().toISOString(),
        ocid,
        basic: {
          name: basic.character_name || name,
          world: basic.world_name || "",
          className: basic.character_class || "",
          level: Number(basic.character_level || 0),
          exp: Number(basic.character_exp || 0),
          expRate: parseFloat(basic.character_exp_rate || "0"),
          guild: basic.character_guild_name || "",
          image: basic.character_image || "",
          accessFlag: basic.access_flag || "",
          liberationCleared: basic.liberation_quest_clear_flag === "true" || basic.liberation_quest_clear === "1"
        },
        stats: {
          combatPower: Number(statMap["전투력"] || 0),
          bossDamage: statMap["보스 몬스터 데미지"] || "0",
          ied: statMap["방어율 무시"] || "0",
          critDamage: statMap["크리티컬 데미지"] || "0",
          dropRate: statMap["아이템 드롭률"] || "0",
          mesoRate: statMap["메소 획득량"] || "0",
          arcaneForce: statMap["아케인포스"] || "0",
          authenticForce: statMap["어센틱포스"] || "0"
        },
        symbols,
        hexaCores,
        items
      });
    }

    // Serve static frontend files from ./public
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Static assets binding (ASSETS) not found.", { status: 404 });
  }
};
