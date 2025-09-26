const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

describe("Auction System", function () {
  // 定义变量
  let owner;
  let seller;
  let bidder1;
  let bidder2;
  
  let factory;
  let testNFT;
  let testERC20;
  let ethPriceFeed;
  let erc20PriceFeed;

  async function deployAuctionFixture() {
    const [deployer, seller, bidder1, bidder2] = await ethers.getSigners();

    // 部署测试 NFT
    const TestNFT = await ethers.getContractFactory("TestNFT");
    const testNFT = await TestNFT.deploy("Test NFT", "TNFT");

    // 部署测试 ERC20
    const TestERC20 = await ethers.getContractFactory("TestERC20");
    const testERC20 = await TestERC20.deploy("Test Token", "TTOKEN", 18);

    // 部署价格预言机
    const MockPriceFeed = await ethers.getContractFactory("MockPriceFeed");
    const ethPriceFeed = await MockPriceFeed.deploy(8, 2000 * 1e8); // 1 ETH = 2000 USD
    const erc20PriceFeed = await MockPriceFeed.deploy(8, 1 * 1e8); // 1 Token = 1 USD

    // 部署 Auction 实现
    const Auction = await ethers.getContractFactory("Auction");
    const auctionImpl = await Auction.deploy();

    // 部署工厂
    const AuctionFactoryBeacon = await ethers.getContractFactory("AuctionFactoryBeacon");
    const factory = await upgrades.deployProxy(
      AuctionFactoryBeacon,
      [await auctionImpl.getAddress()],
      { initializer: "initialize" }
    );

    // 设置价格预言机
    await factory.setPriceFeed(ethers.ZeroAddress, await ethPriceFeed.getAddress());
    await factory.setPriceFeed(await testERC20.getAddress(), await erc20PriceFeed.getAddress());

    // 铸造测试 NFT
    await testNFT.mint(seller.address, 1);
    
    // 给竞拍者铸造测试代币
    await testERC20.mint(bidder1.address, ethers.parseUnits("1000", 18));
    await testERC20.mint(bidder2.address, ethers.parseUnits("1000", 18));

    return {
      deployer,
      seller,
      bidder1,
      bidder2,
      factory,
      testNFT,
      testERC20,
      ethPriceFeed,
      erc20PriceFeed
    };
  }

  beforeEach(async function () {
    const fixture = await loadFixture(deployAuctionFixture);
    owner = fixture.deployer;
    seller = fixture.seller;
    bidder1 = fixture.bidder1;
    bidder2 = fixture.bidder2;
    factory = fixture.factory;
    testNFT = fixture.testNFT;
    testERC20 = fixture.testERC20;
    ethPriceFeed = fixture.ethPriceFeed;
    erc20PriceFeed = fixture.erc20PriceFeed;
  });

  describe("创建拍卖", function () {
    it("应该能够成功创建以太坊拍卖", async function () {
      const nftTokenId = 1;
      const startingPriceUSD = ethers.parseUnits("2000", 8); // 2000 USD (8 decimals for price feed)
      const duration = 3600; // 1小时

      // 授权 NFT
      await testNFT.connect(seller).approve(await factory.getAddress(), nftTokenId);

      // 创建拍卖
      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        nftTokenId,
        ethers.ZeroAddress, // ETH
        duration,
        startingPriceUSD // 以 USD 为单位
      );

      // 获取创建的拍卖地址
      const receipt = await tx.wait();
      const event = receipt.logs.find(log => {
        try {
          const parsed = factory.interface.parseLog(log);
          return parsed && parsed.name === "AuctionCreated";
        } catch {
          return false;
        }
      });
      
      expect(event).to.not.be.undefined;
      const auctionAddress = event.args[3]; // auction 是第4个参数，索引为3
      expect(auctionAddress).to.not.equal(ethers.ZeroAddress);

      // 验证 NFT 转移到拍卖合约
      expect(await testNFT.ownerOf(nftTokenId)).to.equal(auctionAddress);
    });

    it("应该能够成功创建 ERC20 拍卖", async function () {
      const nftTokenId = 1;
      const startingPriceUSD = ethers.parseUnits("100", 8); // 100 USD (8 decimals for price feed)
      const duration = 3600;

      await testNFT.connect(seller).approve(await factory.getAddress(), nftTokenId);

      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        nftTokenId,
        await testERC20.getAddress(),
        duration,
        startingPriceUSD // 以 USD 为单位
      );

      const receipt = await tx.wait();
      const event = receipt.logs.find(log => {
        try {
          const parsed = factory.interface.parseLog(log);
          return parsed && parsed.name === "AuctionCreated";
        } catch {
          return false;
        }
      });
      
      expect(event).to.not.be.undefined;
      expect(event.args[3]).to.not.equal(ethers.ZeroAddress); // auction address
    });
  });

  describe("竞拍功能", function () {
    let auction;

    beforeEach(async function () {
      const nftTokenId = 1;
      const startingPriceUSD = ethers.parseUnits("1000", 8); // 1000 USD (8 decimals for price feed)
      const duration = 3600;

      await testNFT.connect(seller).approve(await factory.getAddress(), nftTokenId);
      
      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        nftTokenId,
        ethers.ZeroAddress,
        duration,
        startingPriceUSD // 以 USD 为单位
      );

      const receipt = await tx.wait();
      const event = receipt.logs.find(log => {
        try {
          const parsed = factory.interface.parseLog(log);
          return parsed && parsed.name === "AuctionCreated";
        } catch {
          return false;
        }
      });
      
      const auctionAddress = event.args[3]; // auction 是第4个参数
      auction = await ethers.getContractAt("Auction", auctionAddress);
    });

    it("应该能够进行有效的竞拍", async function () {
      const bidAmount = ethers.parseUnits("1.5", 18);
      
      // BidPlaced 事件有4个参数: bidder, paymentToken, amount, usdAmount
      // ETH价格是2000 USD，所以1.5 ETH = 3000 USD
      const expectedUsdAmount = ethers.parseUnits("3000", 8); // 价格预言机使用8位小数
      
      await expect(
        auction.connect(bidder1).bid(ethers.ZeroAddress, bidAmount, { value: bidAmount })
      ).to.emit(auction, "BidPlaced")
        .withArgs(bidder1.address, ethers.ZeroAddress, bidAmount, expectedUsdAmount);
    });

    it("应该能够正确结束拍卖", async function () {
      const bidAmount = ethers.parseUnits("1.5", 18);
      
      // 竞拍
      await auction.connect(bidder1).bid(ethers.ZeroAddress, bidAmount, { value: bidAmount });
      
      // 增加时间使拍卖结束
      await time.increase(3601);
      
      // 结束拍卖
      // AuctionEndedWithWinner 事件参数: seller, winner, paymentToken, amount, nft, tokenId
      await expect(auction.connect(bidder2).endAuction())
        .to.emit(auction, "AuctionEndedWithWinner")
        .withArgs(
          seller.address, 
          bidder1.address, 
          ethers.ZeroAddress, 
          bidAmount, 
          await testNFT.getAddress(), 
          1
        );
    });
  });

  describe("ERC20 拍卖", function () {
    let auction;

    beforeEach(async function () {
      const nftTokenId = 1;
      const startingPriceUSD = ethers.parseUnits("100", 8); // 100 USD (8 decimals for price feed)
      const duration = 3600;

      await testNFT.connect(seller).approve(await factory.getAddress(), nftTokenId);
      
      const tx = await factory.connect(seller).createAuction(
        await testNFT.getAddress(),
        nftTokenId,
        await testERC20.getAddress(),
        duration,
        startingPriceUSD // 以 USD 为单位
      );

      const receipt = await tx.wait();
      const event = receipt.logs.find(log => {
        try {
          const parsed = factory.interface.parseLog(log);
          return parsed && parsed.name === "AuctionCreated";
        } catch {
          return false;
        }
      });
      
      const auctionAddress = event.args[3]; // auction 是第4个参数
      auction = await ethers.getContractAt("Auction", auctionAddress);
    });

    it("应该能够使用 ERC20 代币竞拍", async function () {
      const bidAmount = ethers.parseUnits("150", 18);
      
      // 授权代币
      await testERC20.connect(bidder1).approve(await auction.getAddress(), bidAmount);
      
      // ERC20价格是1 USD，所以150 tokens = 150 USD
      const expectedUsdAmount = ethers.parseUnits("150", 8); // 价格预言机使用8位小数
      
      await expect(
        auction.connect(bidder1).bid(await testERC20.getAddress(), bidAmount)
      ).to.emit(auction, "BidPlaced")
        .withArgs(bidder1.address, await testERC20.getAddress(), bidAmount, expectedUsdAmount);
    });
  });
});