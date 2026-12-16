// NZVD2016 height -> Auckland 1946 (AVD-46) height, using LINZ's vertical datum relationship grid for Auckland 1946 (nz_linz_auckht1946-nzvd2016, as published in OSGeo/PROJ-data,
// converted from LINZ's auckht1946-nzvd2016.gtx). The grid gives the offset to ADD to an NZVD2016 height to get the Auckland 1946 height (0.23 to 0.35 m here), and it varies with position:
// the right offset is found by bilinear interpolation between the four surrounding grid nodes, as LINZ describes. Outside the grid (it covers Auckland, Hamilton and Tauranga) there is no answer.
// Nodes are 1/30 degree apart, row 0 is the northern edge (-36.1), column 0 the western edge (174.0). The values below are the offsets in units of 0.0001 m, as little-endian 16 bit numbers.
// Checked against PROJ's own vgridshift on the same file: the results agree to 0.0001 m (dev/checks/avd.mjs).

const GRID = { lon0: 174.0, lat0: -36.1, step: 1 / 30, cols: 67, rows: 58 };
const DATA_B64 =
  "ugu9C8ALwwvHC8sLzwvTC9cL3AvgC+ML5gvnC+YL5AvgC9wL2AvUC9ALzQvLC8gLxQvCC78LvAu4C7ULsguwC60LqwupC6cLpgul" +
  "C6QLpAujC6MLowukC6QLpAulC6YLpgunC6gLqQuqC6oLqwusC60LrQuuC68LrwuwC7ALsQuxC7ILsgu5C7wLvwvDC8cLywvQC9UL" +
  "2gvgC+UL6gvtC+8L7gvrC+YL3wvZC9UL0QvOC8sLyQvGC8MLvwu8C7gLtAuxC64LqwupC6cLpQukC6MLoguiC6ELoQuhC6ILoguj" +
  "C6QLpQulC6YLpwuoC6kLqgurC6wLrQutC64LrwuvC7ALsQuxC7ELsguyC7gLuwu/C8MLxwvMC9EL1wvdC+ML6gvxC/cL+gv5C/QL" +
  "7AviC9oL1AvRC84LzQvKC8cLxAvAC7sLtwuzC7ALrAupC6cLpQujC6ELoAugC58LnwufC58LoAuhC6ELogujC6QLpQunC6gLqQuq" +
  "C6sLrAutC60LrguvC7ALsAuxC7ELsguyC7MLtgu6C74LwgvHC8wL0QvYC98L5wvwC/kLAgwJDAkMAQzyC+QL2AvRC88LzgvOC80L" +
  "ygvFC8ALuwu2C7ILrguqC6cLpAuiC6ALngudC50LnQudC50LnQueC58LoAuhC6ILowulC6YLpwuoC6kLqwusC60LrQuuC68LsAuw" +
  "C7ELsguyC7MLswu1C7gLvAvAC8ULywvRC9gL4AvpC/QLAQwQDB8MJAwUDPgL4QvSC8oLygvOC9IL0QvNC8cLwQu7C7ULsAurC6cL" +
  "pAuhC54LnQubC5oLmguaC5oLmgubC5wLnQueC6ALoQuiC6QLpQunC6gLqQuqC6wLrQuuC68LrwuwC7ELsQuyC7ILswuzC7ILtgu6" +
  "C78LxAvKC9AL2AvgC+oL9wsHDBwMOgxbDDsM7AvbC8ELuwvCC84L2gvdC80LywvCC7oLswutC6gLpAugC50LmwuZC5cLlwuWC5YL" +
  "lwuXC5gLmgubC5wLngugC6ELowulC6YLqAupC6oLrAutC64LrwuwC7ALsQuyC7ILswuzC7QLsAuzC7cLvAvCC8gLzwvWC98L6Qv2" +
  "CwcMIAxMDJoMYg1PDL4LmAuhC7YLzgvpC/kL9wvOC8ILuAuwC6oLpAugC5wLmQuWC5QLkwuTC5ILkwuTC5QLlguXC5kLmwucC54L" +
  "oAuiC6QLpgunC6kLqgusC60LrguvC7ALsQuyC7ILswuzC7QLtAusC7ALtAu5C78LxQvNC9QL3AvlC/AL/wsVDDkMrgyBDAIMSAs9" +
  "C4ULqgvJC+wL5QvfC84LwAu1C6wLpQugC5sLlwuUC5ELkAuOC44LjguPC5ALkQuTC5QLlguZC5sLnQufC6ELowulC6cLqQurC6wL" +
  "rQuvC7ALsQuyC7ILswuzC7QLtAu1C6gLrAuwC7ULuwvCC8oL0gvYC98L6AvyC/8LBgzKCwkMzQtSCzQLjwuRC88LzgvXC9ELxgu6" +
  "C7ALpwugC5oLlQuRC44LjAuKC4kLiQuJC4oLjAuNC48LkguUC5YLmQucC54LoQujC6ULpwupC6sLrQuuC68LsAuxC7ILswu0C7QL" +
  "tAu1C7ULpAunC6oLrwu2C74LyAvQC9UL2AvcC+ML6AvyC/ML5QvKC6YLoQvEC68L0gvWC9ELyAu+C7MLqQugC5kLkwuOC4oLhwuF" +
  "C4QLgwuDC4QLhQuHC4kLjAuPC5ELlAuXC5oLnQugC6MLpQuoC6oLrAutC68LsAuxC7ILswu0C7QLtQu1C7YLtgufC6ELpAupC68L" +
  "uQvHC9QL1QvOC8wL0wvZC7kL8QvoC9gLzgvYC+8L+gvxC+AL0AvCC7ULqgugC5gLkQuLC4YLgwuAC34LfQt8C30LfguAC4ILhQuI" +
  "C4sLjwuSC5YLmQudC6ALowulC6gLqgusC64LsAuxC7ILswu0C7ULtQu2C7YLtgu2C5kLmgudC6ALpQuuC8AL7gvdC7oLtAvAC9oL" +
  "/wsDDPML4QvgC/ULLAxfDBIM6AvNC7oLrAugC5cLjwuIC4ILfgt6C3cLdgt1C3ULdgt4C3oLfQuAC4QLiAuMC5ALlAuYC5wLoAuj" +
  "C6YLqQurC60LrwuxC7ILswu0C7ULtgu2C7YLtwu3C7cLkwuTC5QLlQuYC5wLpgvFC7ELjwuLC54LzQtHDEcM8gvaC9wL9Qs0DIUM" +
  "FgziC8QLrwugC5QLiwuEC34LeAt0C3ALbgttC2wLbQtuC3ELdAt3C3sLgAuFC4kLjguTC5cLnAugC6MLpwupC6wLrguwC7ILswu0" +
  "C7ULtgu3C7cLtwu4C7gLuAuNC4wLiwuKC4kLhwuBC2MLVwtKC0kLZguXC8wL+AvMC7sLwwvWC/QLBQzmC8wLswufC48LhQt+C3gL" +
  "cwtuC2kLZgtkC2ILYgtjC2YLaQttC3ELdgt7C4ELhwuMC5ILlwubC6ALpAuoC6sLrQuwC7ILtAu1C7YLtwu3C7gLuAu4C7kLuQu5" +
  "C4YLhAuCC38LegtzC2YLUQsyC+AK1QopC0wLcguBC1QLmgugC6cLuAvEC78LsAueC4kLeQtzC3ELbAtnC2ILXgtaC1gLVwtXC1kL" +
  "XAtgC2ULagtwC3cLfQuEC4oLkQuWC5wLoQulC6kLrAuvC7ILtAu1C7cLuAu4C7kLuQu6C7oLugu6C7oLgAt9C3oLdQtuC2QLVgtB" +
  "CyYLDQsYC/oK8goZC20LvAuIC3kLagt1C68LmAuXC4sLdgtNC2QLZQthC1wLVgtRC00LSwtKC0sLTgtSC1cLXAtjC2oLcgt6C4EL" +
  "iQuQC5cLnQuiC6cLqwuvC7ILtAu2C7gLuQu6C7oLuwu7C7sLuwu7C7sLugt7C3cLcgtsC2QLWQtLCzkLJAsQC/8KCQsnCqYKSwu/" +
  "C1ULawsYC9kKoguNC4cLfQtvC2QLYAtdC1cLUAtJC0MLPws8CzwLPgtBC0YLTAtTC1sLZAttC3YLfwuIC5ALlwueC6QLqQuuC7EL" +
  "tAu3C7kLugu7C7wLvAu9C70LvAu8C7wLvAu7C3YLcgttC2YLXQtTC0ULNQsiCwwL7gqpCg4KhwoYC1ALVQtQCzgLIwtnC48Ldwty" +
  "C20LZwtgC1gLTgtFCzwLNAsuCywLLAsuCzMLOQtBC0kLUwteC2gLcwt9C4cLkAuZC6ALpwusC7ELtQu4C7oLvAu9C74Lvgu/C78L" +
  "vgu+C74LvQu9C7wLcwtuC2gLYQtZC04LQgszCyILDAvtCr8KjgocCxILOgtGC0cLRgtDCzoLJwtuC2QLbgtrC2ELVAtGCzkLLAsi" +
  "CxsLGAsZCxwLIgsqCzQLPwtKC1cLYwtwC3wLhwuSC5sLowuqC7ALtQu5C7wLvgvAC8ELwQvBC8ELwQvAC8ALvwu+C74LvQtvC2sL" +
  "ZQteC1YLTAtBCzQLJQsTC/4K6QrdCooKMwtDC0ILOwtTC2wLGQukCuMKZgt+C3cLZAtRCz4LKwsaCw0LBAsBCwMLCAsQCxoLJgsz" +
  "C0ELTwteC20LewuIC5QLngunC68LtQu6C74LwQvDC8QLxQvFC8QLxAvDC8ILwQvBC8ALvwu+C20LaAtjC1wLVQtMC0ILNwsrCx4L" +
  "EgsLCw8LXAtmC2gLRAseC/wKCgsNCyULZQuoC6kLigtnC0wLNQsdCwUL8grnCuUK6gryCvwKCQsWCyYLNwtIC1oLawt7C4oLmAuj" +
  "C60LtQu8C8ELxAvHC8gLyQvJC8gLyAvHC8YLxAvDC8ILwQvAC78LawtnC2ELWwtUC00LRAs7CzILKQsjCyILLAtAC00LSgs4CzQL" +
  "0gqUCgULXgvVCywM9wuZC18LRAsvCxEL7ArNCsAKwwrNCtoK5wr1CgYLGAssC0ALVQtqC30LjgudC6oLtQu9C8QLyAvMC84LzgvO" +
  "C84LzQvLC8oLyAvGC8ULwwvCC8ELvwtqC2YLYQtbC1ULTgtHC0ALOQszCy8LLgszCzkLPAs3CykLCgvJCpcKBwttCxIMjQ1BDHIL" +
  "NAs4CzgLDgvKCpQKhwqaCq8KwQrQCuAK8goICyALOQtSC2oLgAuUC6ULswu+C8cLzQvSC9QL1QvVC9UL0wvRC88LzQvLC8gLxgvF" +
  "C8MLwQvAC2kLZQthC1wLVgtQC0oLRAs/CzoLNws1CzYLNgs1Cy4LIAsKC/EK7QoNC04LqAv4C4UL1Qq1CkMLfQsiC6UKFwovCncK" +
  "lwqqCrkKyArcCvUKEgsxC1ALbAuGC50LsAu/C8sL0wvZC90L3gveC90L2wvZC9YL0wvQC80LygvIC8YLxAvCC8ALaQtlC2ELXQtY" +
  "C1MLTgtIC0QLPws8CzoLOAs2CzILLAshCxQLCQsHCw0L9wpIC5QKvwpeCkEKhQsQDCML3AoRCjsKbwqJCpYKoAqsCsAK3goDCyoL" +
  "TwtxC48LqQu+C84L2gvjC+cL6gvqC+gL5gviC98L2wvXC9MLzwvMC8kLxwvEC8ILwQtpC2YLYgteC1oLVQtRC0wLSAtEC0ELPgs7" +
  "CzgLMwstCyULHQsWCxMLEgsYCxwLEQsfC6UKwgoECxwLtQqjCmEKXgp8CoYKhwqFCoUKmArBCvIKJAtSC3sLnQu6C9EL4gvuC/UL" +
  "+Av5C/cL9AvvC+oL5QvfC9oL1gvRC80LygvHC8ULwgvBC2oLZwtjC18LXAtYC1QLUAtMC0gLRQtCCz8LOws2CzELKgskCx8LGwsZ" +
  "CxkLFgsQC/0K1gr1CuAKdQoACvwJZgp8CooKiAqACmwKRApYCpwK4wojC1sLiguxC9EL6Qv7CwYMCwwMDAoMBgwADPkL8gvrC+QL" +
  "3gvYC9MLzgvKC8cLxAvCC8ALagtnC2QLYQteC1oLVwtTC1ALTAtJC0YLQgs/CzoLNQswCyoLJQshCx4LGwsXCxELBwsAC/8K3goU" +
  "ChoKPAqCCo0KjwqNCoMKbwo7CvEJfwrbCisLbAuhC80L7wsJDBoMIwwmDCMMHgwWDA0MBAz6C/EL6AvgC9kL1AvOC8oLxwvEC8IL" +
  "wAtrC2kLZgtjC2ALXQtZC1YLUwtQC00LSgtHC0MLPws6CzULMAsrCycLIgsfCxsLFwsTCxMLHAtQC1cL8AqsCqgKnQqaCpcKkQqD" +
  "CmwKUwpXCucKQwuJC8IL8QsWDDIMQgxHDEUMPQwzDCcMGwwODAEM9gvrC+IL2gvTC84LyQvGC8MLwQu/C2wLagtnC2ULYgtfC1wL" +
  "WgtXC1QLUQtOC0sLSAtECz8LOws2CzALKwsnCyILHwscCxwLHwsoC0ALKgveCsYKswqqCqUKpAqlCqUKowqiCqEKFgtuC7IL6wsd" +
  "DEgMZwx1DHMMaAxaDEoMOgwpDBgMCAz6C+0L4wvaC9ILzAvIC8QLwQu/C70LbQtrC2kLZwtkC2ILXwtdC1oLWAtVC1MLUAtNC0kL" +
  "RQtACzsLNgswCyoLJgsiCx8LIQsoCyULFAv6CuMKzAq6CrAKrQqxCroKyArbCu4KBQtpC6wL5AsbDFAMhQyvDLoMpwyODHgMYwxM" +
  "DDYMIQwNDPwL7QvhC9cLzwvJC8ULwQu/C70LvAtuC20LawtpC2YLZAtiC2ALXgtcC1oLVwtVC1ILTwtLC0cLQgs7CzQLLAsnCyYL" +
  "IAsYC0ALOgvdCusK4grOCroKrgqtCrcKywrnCg4LRAujC9sL7wsYDEsMgwzCDCINJw3UDLIMlwx8DF8MQgwoDBAM/AvrC90L0wvL" +
  "C8ULwQu+C7wLugu5C3ALbgtsC2sLaQtnC2ULYwtiC2ALXgtcC1oLWAtWC1ILTgtJC0ILOAstCyMLJAtJC8kKAwtBC+4KBQvtCs0K" +
  "sQqhCqIKtArTCv0KNAuDCwoMHAwkDEMMdAyzDPMMKQ0ADekM0wy4DJYMcQxNDCwMEAz4C+UL1wvMC8QLvwu8C7oLuAu3C7cLcQtw" +
  "C24LbQtrC2oLaAtnC2ULZAtjC2ELYAteC10LWgtXC1ILSwtACy0LFAsICyULVwtUC2QLgQs1C/4KyQqaCoEKhwqkCtAKBgtHC5cL" +
  "/Qs/DEIMXwyPDNgMRQ0lDfEM/wz7DOEMtAyBDFMMKwwKDO8L2wvMC8ILuwu3C7ULtAu0C7QLtAtyC3ELcAtvC20LbAtrC2oLaQto" +
  "C2cLZgtmC2ULZAtjC2ELXgtZC04LOAsHC6sKCQt/C6kLsQuJC0oLGQvDCmcKPgpUCokKxQoGC0wLkQvXCxEMTAxmDJMM3AxcDSkN" +
  "FQ0fDT0NIg3SDI0MUwwkDP4L4QvLC70LtAuwC64LrguvC7ALsQuyC3QLcwtyC3ELcAtvC24LbQttC2wLbAtrC2sLawtsC2wLbAts" +
  "C2oLZgtZCy8LxgqPC+ELEgwfDP4LcQtCC7oK9gmpCQ0KaQq3Cv8KSAuFC8AL9QsiDE0Mfwy/DPQMCw0WDTENaQ1cDeYMjAxIDBMM" +
  "6QvKC7ULqAuiC6ELowumC6kLqwutC68LdQt0C3MLcgtyC3ELcQtwC3ALcAtwC3ALcQtyC3MLdQt3C3oLfguDC4wLowskDDsMZwyV" +
  "DMQMowyZCwQLkgq9CfoI3wlVCq0K+Ao9C3oLsAvfCwIMJgxcDJsMzQztDAUNJQ1wDXsN2Ax3DC8M9gvLC6oLlQuLC4sLkAuXC54L" +
  "owunC6sLrQt2C3YLdQt0C3QLcwtzC3MLcwtzC3QLdQt2C3gLewt+C4ILiAuRC58LuAvpC0IMBg0QDa0MlAwrDKwLKgutCiEKcQny" +
  "CVkKrAr4CjoLdQuoC9ML8AvZCzEMjAy8DNkM7Qz+DAcN7gylDE4MBQzNC6ILgAtpC2MLbQt+C40LmAufC6QLqAurC3gLdwt2C3YL" +
  "dgt2C3YLdgt2C3cLeAt5C3sLfguBC4ULiwuUC6ALsgvPC/wLQQyXDL0MfgxFDPwLowtFC+YKjQpRClUKVwq4Cv8KPgt3C6gL1Av3" +
  "CxsMYAyaDL4MzwzWDNIMwwyrDHMMDwzMC5gLcQtMCyoLKAtLC3ELhwuUC50LowunC6oLeQt4C3gLeAt4C3gLeAt4C3kLegt7C30L" +
  "fwuCC4YLjAuSC5wLqQu7C9UL+AsiDEgMVAw/DBQM3gufC10LHgvrCs0KwgqvCsoKDQtLC38LrgvbCwoMQQyMDNAMzAzQDMkMsgyE" +
  "DHwMDAypC5cLQAtKCyILxQqsCjoLdQuJC5ULnQuiC6cLqgt6C3oLeQt5C3kLegt6C3sLewt9C34LgAuDC4YLiguQC5cLoQutC70L" +
  "0QvpCwIMFQwZDAwM8AvKC54LcwtMCzILKws2C3wKyQosC2ALiwu1C+MLFQxQDJQMzgzdDN4MzAymDGMMLwzpC8ELlwtyCzMLwQqZ" +
  "ChELoAuJC5ELmQufC6QLpwuqC3sLewt7C3sLewt7C3wLfAt9C38LgQuDC4ULiQuNC5MLmguiC60LugvJC9kL6AvxC/IL6AvVC7sL" +
  "nguDC28LZgtpC7MLWgtGC2YLeguWC7oL5gsZDFQMlgzYDAENAA3jDLEMeQxRDCkM+QvJC5kLXAvzCvAKTAuLC5kLmwufC6ILpgup" +
  "C6sLfAt8C3wLfAt8C30LfQt+C38LgQuDC4ULhwuLC48LlAuaC6ILqwu1C8ALygvTC9cL1gvOC8ALrwucC40LhguOC6ALvwtFDPkL" +
  "oAuKC5gLuAvjCxQMTgyTDPIMcw0lDRYN0gxZDIkMcwwsDPYLywulC4gLfwuNC6ILpgulC6ULpguoC6oLrAt9C30LfQt9C34Lfgt/" +
  "C4ALgQuCC4QLhguJC4wLkAuVC5oLoAunC68Ltgu9C8ILxAvBC7sLsAukC5cLjguOC6EL5Qs7Dc4MSgyTC3sLiwutC9gLCQxADH8M" +
  "yQwODR0Ngw0LDRgMugyqDEsMGgz7C+4L9wsNDPALywu0C6wLqQuqC6sLrAuuC34Lfgt+C34Lfwt/C4ALgQuCC4MLhQuHC4oLjQuQ" +
  "C5QLmQueC6MLqAutC7ILtAu0C7ELqwujC5kLjwuHC4YLkQu3C8cLbAvYCjYLTAtwC5oLxwv3CyoMXwyUDMAM4QzsDL0Mhwx7DHEM" +
  "TgwuDBwMHwxHDMAMWQzcC7ULrQusC6wLrQuuC68Lfgt/C38LfwuAC4ALgQuCC4MLhAuGC4gLiguNC5ALkwuXC5sLnwuiC6YLqAup" +
  "C6gLpAufC5cLjguEC3sLcgtrC1kLHgt8CuEJuAoSC1ALhAu0C+MLEQw9DGYMiAydDKEMkQx6DGgMWAxFDDMMKgwyDFgMzQwlDJcL" +
  "pgurC60LrguvC7ALsQt/C38LgAuAC4ALgQuCC4MLhAuFC4YLiAuKC4wLjwuSC5ULlwuaC50LnwugC6ALnguaC5QLjQuEC3kLbQtd" +
  "C0cLHwvRCk0Kxwl5Cu0KOAtyC6MLzwv5Cx8MQAxbDGwMcQxsDGEMVAxHDDoMLwwpDCsMNAwfDJ4LZwueC6sLrwuxC7ELsguzC4AL" +
  "gAuAC4ELgQuCC4ILgwuEC4ULhwuIC4oLjAuOC5ALkguUC5YLmAuZC5kLmAuVC5ELjAuEC3sLbwthC04LMwsIC8QKVgr2CYoK6Qov" +
  "C2YLlQu+C+MLBAwhDDcMRgxNDE0MSAxADDcMLgwlDB4MGQwPDPMLyQuzC6sLsAuyC7MLtAu0C7ULgAuBC4ELgQuCC4ILgwuEC4UL" +
  "hguHC4gLiguLC40LjguQC5ILkwuUC5QLkwuSC48LiwuFC30LdAtoC1oLRwstCwkL2wqqCpsKwQr9CjMLYwuMC7EL0gvvCwcMGwwo" +
  "DDAMMwwyDC0MJwwgDBkMEgwKDP0L6gvUC8MLugu3C7cLtwu3C7YLtguBC4ELgQuCC4ILgwuDC4QLhQuGC4cLiAuJC4oLjAuNC44L" +
  "jwuQC5ALkAuPC40LiQuFC4ALeAtvC2QLVwtGCzALFwv7CuYK4gr1ChgLPwtlC4gLqAvFC94L8wsEDBEMGQwdDB4MHAwYDBMMDQwG" +
  "DP4L8wvlC9cLywvDC74Luwu6C7kLuQu4C4ELgQuCC4ILgguDC4QLhAuFC4YLhwuIC4kLiguLC4sLjAuNC40LjQuMC4sLiQuFC4EL" +
  "fAt1C20LYwtXC0kLOQsnCxcLDQsOCxsLMQtNC2sLhwuiC7sL0AvjC/IL/gsGDAsMDQwNDAsMBwwCDPwL9QvsC+IL1wvOC8cLwgu/" +
  "C70Luwu6C7oLgguCC4ILgguDC4MLhAuEC4ULhguGC4cLiAuJC4kLiguLC4sLiwuKC4kLiAuFC4ILfgt5C3MLbAtkC1oLTwtDCzcL" +
  "LgspCywLNQtGC1sLcQuJC58LtAvGC9YL5AvvC/cL/Av/C/8L/gv8C/gL8wvtC+YL3gvXC9ALygvFC8ILvwu9C7wLuwuCC4ILgguD" +
  "C4MLgwuEC4QLhQuGC4YLhwuHC4gLiAuJC4kLiQuJC4gLhwuFC4MLgAt9C3gLcwttC2YLXgtVC00LRQtACz4LQQtJC1YLZgt4C4sL" +
  "nQuuC74LzAvYC+IL6gvvC/IL9AvzC/IL7wvrC+YL4QvbC9ULzwvLC8cLwwvBC78LvQu8C4ILgguDC4MLgwuEC4QLhAuFC4ULhguG" +
  "C4cLhwuIC4gLiAuIC4cLhwuFC4QLggt/C3wLeAtzC24LaAtiC1wLVgtRC08LTgtSC1gLYwtvC34LjQucC6sLuAvFC88L2AvfC+QL" +
  "6AvpC+oL6QvnC+QL4QvcC9gL0wvPC8sLxwvEC8ILwAu+C70LgguDC4MLgwuDC4QLhAuEC4ULhQuGC4YLhguHC4cLhwuHC4cLhguF" +
  "C4QLgwuBC34Lewt4C3QLcAtrC2cLYgteC1sLWgtbC14LZAttC3cLgwuPC5wLqAu0C74LyAvQC9YL2wvfC+EL4gvhC+AL3gvbC9gL" +
  "1QvRC80LygvHC8ULwgvBC78LvguDC4MLgwuDC4MLhAuEC4QLhQuFC4ULhguGC4YLhguGC4YLhguFC4QLgwuCC4ALfgt8C3kLdgty" +
  "C28LawtoC2ULZAtkC2ULaAtuC3ULfQuHC5ELnAumC7ALugvCC8kLzwvTC9cL2QvaC9sL2gvZC9cL1AvSC88LzAvJC8cLxAvDC8EL" +
  "vwu+C4MLgwuDC4MLhAuEC4QLhAuFC4ULhQuFC4YLhguGC4YLhQuFC4ULhAuDC4ELgAt+C3wLegt3C3ULcgtvC20LbAtrC2sLbQtw" +
  "C3ULewuCC4oLkwucC6ULrgu2C70LwwvJC80L0AvTC9QL1QvVC9QL0wvRC88LzQvKC8gLxgvEC8ILwQvAC78LgwuDC4MLgwuEC4QL" +
  "hAuEC4ULhQuFC4ULhQuFC4ULhQuFC4ULhAuDC4ILgQuAC38LfQt7C3kLdwt1C3MLcgtxC3ELcgt0C3cLewuAC4YLjQuVC50LpAus" +
  "C7MLuQu/C8QLyAvLC80LzwvQC9AL0AvPC84LzAvKC8kLxwvFC8QLwgvBC8ALvws=";

let grid = null;
function load() {
  if (grid) return grid;
  const bin = atob(DATA_B64), n = GRID.cols * GRID.rows;
  grid = new Float64Array(n);
  for (let i = 0; i < n; i++) grid[i] = (bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8)) / 10000;
  return grid;
}

/** The offset in metres to add to an NZVD2016 height at this position (WGS84 / NZGD2000 degrees), or null outside the grid. */
export function nzvdToAvd1946Offset(lon, lat) {
  const x = (lon - GRID.lon0) / GRID.step, y = (GRID.lat0 - lat) / GRID.step;
  if (!(x >= 0 && y >= 0 && x <= GRID.cols - 1 && y <= GRID.rows - 1)) return null;
  const g = load(), x0 = Math.min(Math.floor(x), GRID.cols - 2), y0 = Math.min(Math.floor(y), GRID.rows - 2), fx = x - x0, fy = y - y0;
  const v = (r, c) => g[r * GRID.cols + c];
  return v(y0, x0) * (1 - fx) * (1 - fy) + v(y0, x0 + 1) * fx * (1 - fy) + v(y0 + 1, x0) * (1 - fx) * fy + v(y0 + 1, x0 + 1) * fx * fy;
}

/** The Auckland 1946 height (metres, to the millimetre) for an NZVD2016 height at this position, or null if it is outside the grid or the height is not a number. */
export function avd1946FromNzvd(h, lon, lat) {
  const off = Number.isFinite(h) ? nzvdToAvd1946Offset(lon, lat) : null;
  return off == null ? null : Math.round((h + off) * 1000) / 1000;
}

/** The NZVD2016 height (metres, to the millimetre) for an Auckland 1946 height at this position: the AVD height minus the grid offset. Null if outside the grid or the height is not a number. */
export function nzvdFromAvd1946(h, lon, lat) {
  const off = Number.isFinite(h) ? nzvdToAvd1946Offset(lon, lat) : null;
  return off == null ? null : Math.round((h - off) * 1000) / 1000;
}
