import { ethers, upgrades } from "hardhat";
import { ContractFactory } from "ethers";

async function main() {
  console.log("开始部署拍卖系统...");

  // 获取部署者账户
  const [deployer] = await ethers.getSigners();
  console.log("部署者地址:", deployer.address);

  // 1. 首先部署拍卖合约实现
  console.log("\n1. 部署 Auction 合约实现...");
  const AuctionFactory: ContractFactory = await ethers.getContractFactory("Auction");
  const auctionImpl = await AuctionFactory.deploy();
  await auctionImpl.waitForDeployment();
  const auctionImplAddress = await auctionImpl.getAddress();
  console.log("Auction 实现合约地址:", auctionImplAddress);

  // 2. 部署工厂合约（可升级）
  console.log("\n2. 部署 AuctionFactoryBeacon 合约...");
  const AuctionFactoryBeacon = await ethers.getContractFactory("AuctionFactoryBeacon");
  
  const factory = await upgrades.deployProxy(
    AuctionFactoryBeacon,
    [auctionImplAddress],
    { 
      initializer: "initialize",
      kind: "transparent"
    }
  );
  await factory.waitForDeployment();
  const factoryAddress = await factory.getAddress();
  console.log("AuctionFactoryBeacon 代理合约地址:", factoryAddress);

  // 3. 部署测试用的 NFT 合约
  console.log("\n3. 部署测试 NFT 合约...");
  const TestNFT = await ethers.getContractFactory("TestNFT");
  const testNFT = await TestNFT.deploy("Test NFT", "TNFT");
  await testNFT.waitForDeployment();
  const testNFTAddress = await testNFT.getAddress();
  console.log("测试 NFT 合约地址:", testNFTAddress);

  // 4. 部署测试用的 ERC20 代币
  console.log("\n4. 部署测试 ERC20 代币...");
  const TestERC20 = await ethers.getContractFactory("TestERC20");
  const testERC20 = await TestERC20.deploy("Test Token", "TTOKEN", 18);
  await testERC20.waitForDeployment();
  const testERC20Address = await testERC20.getAddress();
  console.log("测试 ERC20 合约地址:", testERC20Address);

  // 5. 部署模拟价格预言机
  console.log("\n5. 部署模拟价格预言机...");
  const MockPriceFeed = await ethers.getContractFactory("MockPriceFeed");
  
  // ETH 价格预言机 (1 ETH = 2000 USD)
  const ethPriceFeed = await MockPriceFeed.deploy(8, 2000 * 1e8);
  await ethPriceFeed.waitForDeployment();
  const ethPriceFeedAddress = await ethPriceFeed.getAddress();
  console.log("ETH 价格预言机地址:", ethPriceFeedAddress);

  // ERC20 价格预言机 (1 Token = 1 USD)
  const erc20PriceFeed = await MockPriceFeed.deploy(8, 1 * 1e8);
  await erc20PriceFeed.waitForDeployment();
  const erc20PriceFeedAddress = await erc20PriceFeed.getAddress();
  console.log("ERC20 价格预言机地址:", erc20PriceFeedAddress);

  // 6. 在工厂中设置价格预言机
  console.log("\n6. 设置价格预言机...");
  await factory.setPriceFeed(ethers.ZeroAddress, ethPriceFeed.target); // ETH
  await factory.setPriceFeed(testERC20Address, erc20PriceFeed.target); // ERC20
  console.log("价格预言机设置完成");

  console.log("\n=== 部署完成 ===");
  console.log("AuctionFactoryBeacon:", factoryAddress);
  console.log("Auction 实现合约:", auctionImplAddress);
  console.log("测试 NFT:", testNFTAddress);
  console.log("测试 ERC20:", testERC20Address);
  console.log("ETH 价格预言机:", ethPriceFeedAddress);
  console.log("ERC20 价格预言机:", erc20PriceFeedAddress);

  // 返回合约地址用于测试
  return {
    factoryAddress,
    auctionImplAddress,
    testNFTAddress,
    testERC20Address,
    ethPriceFeedAddress,
    erc20PriceFeedAddress,
  };
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});