import { test } from './helpers';
import { victoryScenario } from './victory-helpers';

test('모바일 승리 연출: 폴드승은 WINNER, 100BB 이상 올인 승리는 BIG POT WIN과 줄인 컨페티, 같은 등급의 효과음이 한 번 난다', async ({ browser }) => {
  await victoryScenario(browser, true);
});
