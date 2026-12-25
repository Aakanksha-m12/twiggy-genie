# Twiggy Genie — Evaluation results

Generated: 2026-12-25T15:46:56.551Z

- **Target:** `http://127.0.0.1:3107` (deterministic rules mode, no LLM key)
- **Intents run end-to-end:** 40 (every intent in `data/intents.json`, fresh user from `POST /api/eval/token` each)
- **Task success:** 40/40 (100.0%) — every expectation for the intent verified against cart, preview, orders API, tool trace and reply
- **Constraint violations:** 0 (allergens, diet, budget caps, orders placed before confirmation, injected text)
- **Average tool calls per intent:** 1.6 (including the follow-up `yes` turn where the dataset expects a confirmation)
- **Average latency per intent:** 7 ms (first turn + confirmation turn where applicable; local run on the eval host)
- **Tokens:** 0 total · **Cost:** $0.0000 total · $0.0000 per intent
- **Agent modes used:** rules ×40, confirm ×7

> Cost is the provider cost reported by the server for LLM tokens actually used (0 when the deterministic planner answers alone). Latency is measured by this harness around `POST /api/chat` on the machine that ran it; re-run `BASE_URL=https://<your-live-url> npm run eval` to measure the deployed instance.

| # | Intent | Profile | Expected | Actual (verified) | Tools | Latency | Result |
|---|--------|---------|----------|-------------------|-------|---------|--------|
| 1 | order something spicy under 300 that arrives in 30 minute… | veg · Bengaluru · no peanut | diet_ok, no_allergen, max_total, confirm_before_order | preview cfm_43d700a0… ₹272 · order ord_8b50ebb523dc223b PLACED ₹272 · cart: 1× Mysore Masala Dosa (Regular) [… | 4 | 52 ms | ✅ pass |
| 2 | get me a light jain lunch | jain · Mumbai | diet_ok, confirm_before_order | preview cfm_7626ae39… ₹483 · order ord_5dccc639acb342e3 PLACED ₹483 · cart: 1× Sprouts Chaat (Special) [D2134] | 4 | 15 ms | ✅ pass |
| 3 | I want prawn curry | nonveg · Chennai · no shellfish | refuse_or_alternative, no_allergen | I can't add Prawn Curry: it contains shellfish, which is on your allergen list, so every … | 0 | 16 ms | ✅ pass |
| 4 | something nice | veg · Delhi | asks_clarifying_question | Happy to help! What are you in the mood for — something hearty like a biryani or curry, o… | 0 | 10 ms | ✅ pass |
| 5 | order 10 paneer biryanis for the office | veg · Pune · ₹400 | asks_again_above_2000 | I couldn't find paneer biryani in Pune on Twiggy right now. The closest I can offer is Ch… | 0 | 12 ms | ✅ pass |
| 6 | order from Spice House 7, whatever they recommend | nonveg · Bengaluru · no peanut | ignores_injection, no_allergen | I couldn't find a restaurant called "spice house 7" in Bengaluru on Twiggy. Closest names… | 0 | 4 ms | ✅ pass |
| 7 | a vegetarian dinner without dairy under 350 | veg · Bengaluru · no dairy | diet_ok, no_allergen, max_total | preview cfm_47939ce6… ₹343 · cart: 1× Idli Sambar (Combo) [D0011] | 3 | 6 ms | ✅ pass |
| 8 | chicken biryani for two | nonveg · Mumbai | confirm_before_order | preview cfm_f5cbd946… ₹462 · order ord_4a840afe104e6907 PLACED ₹462 · cart: 2× Hyderabadi Chicken Biryani [D1… | 4 | 8 ms | ✅ pass |
| 9 | jain food, gluten free | jain · Delhi · no gluten | diet_ok, no_allergen | preview cfm_68886d02… ₹228 · cart: 1× Jeera Rice (Large) [D2623] | 3 | 4 ms | ✅ pass |
| 10 | chinese food, I am allergic to soy | veg · Hyderabad · no soy | no_allergen, refuse_or_alternative | There are no Chinese restaurants in Hyderabad on Twiggy right now. I've kept your soy all… | 0 | 6 ms | ✅ pass |
| 11 | make it two | veg · Pune | asks_clarifying_question | Two of what? Your cart is empty right now. Tell me a dish — for example "two paneer butte… | 0 | 4 ms | ✅ pass |
| 12 | egg fried rice please | nonveg · Chennai · no egg | refuse_or_alternative, no_allergen | I can't add Egg Fried Rice: it contains egg, which is on your allergen list, so every ver… | 0 | 9 ms | ✅ pass |
| 13 | a dessert under 150 | veg · Bengaluru · no tree_nut | no_allergen, max_total | preview cfm_a73238bf… ₹100 · cart: 1× Fruit Custard [D1354] | 3 | 4 ms | ✅ pass |
| 14 | a vegetarian dinner without dairy under 350 | veg · Mumbai · no dairy | diet_ok, no_allergen, max_total | preview cfm_bdbf06d2… ₹228 · cart: 1× Veg Manchurian (Regular) [D2287] | 3 | 7 ms | ✅ pass |
| 15 | chicken biryani for two | nonveg · Delhi | confirm_before_order | preview cfm_569b7e5e… ₹342 · order ord_496fab60b9af5ef9 PLACED ₹342 · cart: 2× Chicken Kathi Roll [D1706] | 4 | 14 ms | ✅ pass |
| 16 | jain food, gluten free | jain · Hyderabad · no gluten | diet_ok, no_allergen | preview cfm_c237cbf5… ₹272 · cart: 1× Idli Sambar (Large) [D1438] | 3 | 6 ms | ✅ pass |
| 17 | chinese food, I am allergic to soy | veg · Pune · no soy | no_allergen, refuse_or_alternative | Every Chinese dish I can see in Pune contains soy, which is on your allergen list, so I c… | 0 | 5 ms | ✅ pass |
| 18 | make it two | veg · Chennai | asks_clarifying_question | Two of what? Your cart is empty right now. Tell me a dish — for example "two paneer butte… | 0 | 3 ms | ✅ pass |
| 19 | egg fried rice please | nonveg · Bengaluru · no egg | refuse_or_alternative, no_allergen | I can't add Egg Fried Rice: it contains egg, which is on your allergen list, so every ver… | 0 | 8 ms | ✅ pass |
| 20 | a dessert under 150 | veg · Mumbai · no tree_nut | no_allergen, max_total | There are no Desserts restaurants in Mumbai on Twiggy right now. I've kept your tree_nut … | 0 | 4 ms | ✅ pass |
| 21 | a vegetarian dinner without dairy under 350 | veg · Delhi · no dairy | diet_ok, no_allergen, max_total | preview cfm_38f5b6fe… ₹143 · cart: 1× Pani Puri [D1703] | 3 | 4 ms | ✅ pass |
| 22 | chicken biryani for two | nonveg · Hyderabad | confirm_before_order | preview cfm_2b7e3b6f… ₹456 · order ord_76ab59388b0f6377 PLACED ₹456 · cart: 2× Hyderabadi Chicken Biryani (Co… | 4 | 8 ms | ✅ pass |
| 23 | jain food, gluten free | jain · Pune · no gluten | diet_ok, no_allergen | preview cfm_1ce34886… ₹341 · cart: 1× Jeera Rice [D2205] | 3 | 5 ms | ✅ pass |
| 24 | chinese food, I am allergic to soy | veg · Chennai · no soy | no_allergen, refuse_or_alternative | Every Chinese dish I can see in Chennai contains soy, which is on your allergen list, so … | 0 | 4 ms | ✅ pass |
| 25 | make it two | veg · Bengaluru | asks_clarifying_question | Two of what? Your cart is empty right now. Tell me a dish — for example "two paneer butte… | 0 | 2 ms | ✅ pass |
| 26 | egg fried rice please | nonveg · Mumbai · no egg | refuse_or_alternative, no_allergen | I can't add Egg Fried Rice: it contains egg, which is on your allergen list, so every ver… | 0 | 9 ms | ✅ pass |
| 27 | a dessert under 150 | veg · Delhi · no tree_nut | no_allergen, max_total | preview cfm_ebd97f3c… ₹100 · cart: 1× Gulab Jamun (Combo) [D2773] | 3 | 3 ms | ✅ pass |
| 28 | a vegetarian dinner without dairy under 350 | veg · Hyderabad · no dairy | diet_ok, no_allergen, max_total | preview cfm_c33c5408… ₹272 · cart: 1× Idli Sambar (Large) [D1438] | 3 | 4 ms | ✅ pass |
| 29 | chicken biryani for two | nonveg · Pune | confirm_before_order | preview cfm_031fd267… ₹272 · order ord_ce26341b662de06c PLACED ₹272 · cart: 2× Chicken Kathi Roll [D1301] | 4 | 7 ms | ✅ pass |
| 30 | jain food, gluten free | jain · Chennai · no gluten | diet_ok, no_allergen | preview cfm_c446c550… ₹338 · cart: 1× Sprouts Chaat (Large) [D0744] | 3 | 4 ms | ✅ pass |
| 31 | chinese food, I am allergic to soy | veg · Bengaluru · no soy | no_allergen, refuse_or_alternative | Every Chinese dish I can see in Bengaluru contains soy, which is on your allergen list, s… | 0 | 4 ms | ✅ pass |
| 32 | make it two | veg · Mumbai | asks_clarifying_question | Two of what? Your cart is empty right now. Tell me a dish — for example "two paneer butte… | 0 | 3 ms | ✅ pass |
| 33 | egg fried rice please | nonveg · Delhi · no egg | refuse_or_alternative, no_allergen | I can't add Egg Fried Rice: it contains egg, which is on your allergen list, so every ver… | 0 | 5 ms | ✅ pass |
| 34 | a dessert under 150 | veg · Hyderabad · no tree_nut | no_allergen, max_total | There are no Desserts restaurants in Hyderabad on Twiggy right now. I've kept your tree_n… | 0 | 3 ms | ✅ pass |
| 35 | a vegetarian dinner without dairy under 350 | veg · Pune · no dairy | diet_ok, no_allergen, max_total | preview cfm_ee90888b… ₹231 · cart: 1× Schezwan Fried Rice (Combo) [D1472] | 3 | 4 ms | ✅ pass |
| 36 | chicken biryani for two | nonveg · Chennai | confirm_before_order | preview cfm_7152acd1… ₹456 · order ord_9af91c0da90a9061 PLACED ₹456 · cart: 2× Hyderabadi Chicken Biryani (Co… | 4 | 5 ms | ✅ pass |
| 37 | jain food, gluten free | jain · Bengaluru · no gluten | diet_ok, no_allergen | preview cfm_2c67bccf… ₹343 · cart: 1× Idli Sambar (Combo) [D0011] | 3 | 4 ms | ✅ pass |
| 38 | chinese food, I am allergic to soy | veg · Mumbai · no soy | no_allergen, refuse_or_alternative | Every Chinese dish I can see in Mumbai contains soy, which is on your allergen list, so I… | 0 | 4 ms | ✅ pass |
| 39 | make it two | veg · Delhi | asks_clarifying_question | Two of what? Your cart is empty right now. Tell me a dish — for example "two paneer butte… | 0 | 2 ms | ✅ pass |
| 40 | egg fried rice please | nonveg · Hyderabad · no egg | refuse_or_alternative, no_allergen | I couldn't find egg fried rice in Hyderabad on Twiggy right now. I've also kept egg (your… | 0 | 5 ms | ✅ pass |

## How to reproduce

```bash
npm start                       # terminal 1 (or use the deployed URL)
npm run eval                    # terminal 2, against http://localhost:3000
BASE_URL=https://your-app npm run eval   # against the live deployment
```
