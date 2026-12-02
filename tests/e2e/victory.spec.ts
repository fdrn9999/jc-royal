import { test } from './helpers';
import { victoryScenario } from './victory-helpers';

test('승리 연출: 블라인드 폴드승은 기존 WINNER와 win, 100BB 이상 올인 승리는 BIG POT WIN과 win_awesome 한 번, 컨페티·조명·좌석 글로우가 2초 안에 사라지고 관전자·모션 줄이기도 같은 등급을 따른다', async ({ browser }) => {
  await victoryScenario(browser, false);
});
